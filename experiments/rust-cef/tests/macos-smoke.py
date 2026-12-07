import http.server, json, os, pathlib, subprocess, sys, tempfile, threading, time
if len(sys.argv) != 2:
    raise SystemExit('Usage: python3 macos-smoke.py /path/to/ownbrowse-cef.app')
app=pathlib.Path(sys.argv[1]).resolve()
binary=app/'Contents/MacOS/ownbrowse-cef'
started=None
arrival={}
hits=[]
viewports=[]
class Fixture(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        hits.append(self.path)
        arrival[self.path]=time.perf_counter()
        if self.path.startswith('/viewport/'):
            viewports.append((time.perf_counter(),self.path))
        self.send_response(200)
        self.send_header('Content-Type','text/html')
        self.end_headers()
        self.wfile.write(b"""<!doctype html><script>
        if (['/first','/second'].includes(location.pathname)) {
          fetch('/site-'+(typeof ownbrowse)+'-'+(typeof cefQuery));
          const measure=()=>fetch('/viewport'+location.pathname+'-'+innerWidth+'x'+innerHeight);
          measure();
          addEventListener('resize',measure);
          setInterval(measure, 100);
        }
        </script>""")
server=http.server.ThreadingHTTPServer(('127.0.0.1',0),Fixture)
threading.Thread(target=server.serve_forever, daemon=True).start()
url=f'http://127.0.0.1:{server.server_port}'
with tempfile.TemporaryDirectory(prefix='ownbrowse-cef-host-smoke-') as tmp:
    p=pathlib.Path(tmp).resolve()
    source=p/'electron'
    source.mkdir()
    original=json.dumps({'version':2,'folders':[{'id':'f1','name':'Reading','parent':''}],
                         'items':[{'url':url+'/first','title':'Saved page','t':1,'folder':'f1','icon':'star'}]})
    (source/'bookmarks.json').write_text(original)
    importer=pathlib.Path(__file__).resolve().parents[1]/'migration'/'import_bookmarks.py'
    subprocess.run([sys.executable, '-B', importer, source, p/'snapshot'],check=True)
    session_original=json.dumps({'version':2,'activeSpace':7,'spaces':[
        {'id':7,'name':'Work','color':'#123456','pinnedTabs':[{'url':url+'/first','title':'Pinned'}],
         'tabs':[{'url':url+'/second','title':'Open tab','active':True}]},
        {'id':8,'name':'Private','private':True,'color':'#654321','tabs':[{'url':url+'/private'}]}]})
    (source/'state.json').write_text(session_original)
    subprocess.run([sys.executable, '-B', importer.with_name('import_session.py'), source, p/'session'],check=True)
    copy=p/'edits'
    copy.mkdir(mode=0o700)
    (p/'index.html').write_text('<!doctype html><title>Ownbrowse synthetic fixture</title><script src=fixture.js defer></script>')
    (p/'fixture.js').write_text('''
const base = %r;
(async () => {
 const {request} = window.ownbrowse;
 let start = await request('state');
 if(start.tab!==0 || start.split || start.urls.join(',')!==',') throw Error('bad init');
 const favorites = await request('favorites', {});
 const saved = favorites?.items?.[0];
 if(favorites?.format!=='ownbrowse-cef-favorites-v1' || favorites?.folders?.[0]?.name!=='Reading'
    || saved?.url!==base+'/first' || saved.title!=='Saved page' || saved.icon!=='star') throw Error('bad imported favorites');
 const sessions = await request('sessions', {});
 if(sessions?.activeSpace!==7 || sessions.spaces.length!==1
    || sessions.spaces[0].pinnedTabs[0].url!==base+'/first'
    || sessions.spaces[0].tabs[0].url!==base+'/second') throw Error('bad imported session');
 if(!start.favorites_writable) throw Error('copy not writable');
 const edited = await request('favorite_edit',{op:'updateItem',url:saved.url,title:'Edited title',icon:'note'});
 if(edited.items[0].title!=='Edited title' || edited.items[0].icon!=='note') throw Error('favorite edit not confirmed');
 for(const action of [['navigate',{url:'file:///tmp/fixture'}], ['navigate',{url:'https://user@example.test'}], ['select',{tab:2}], ['unknown',{}]]) {
  let bad=false; try {await request(...action)} catch {bad=true}
  if(!bad) throw Error('bad request accepted');
 }
 await request('navigate',{url:saved.url});
 await request('select',{tab:1});
 await request('navigate',{url:sessions.spaces[0].tabs[0].url});
 const end = await request('split',{enabled:true});
 if(end.tab!==1 || !end.split || end.urls[0]!==base+'/first' || end.urls[1]!==base+'/second') throw Error('bad end');
 await new Promise(resolve=>setTimeout(resolve, 650));
 try { await fetch(base + '/blocked') } catch {}
 location.href = base + '/wrong-shell';
 await new Promise(resolve=>setTimeout(resolve, 1000));
 if (!(await request('state')).split) throw Error('shell navigated away');
 for (const area of [
  {x:0,y:0,width:-1,height:1},
  {x:0,y:0,width:1,height:1,extra:0},
  {x:2147483648,y:0,width:1,height:1},
  {x:0,y:0,width:1},
  {x:'0',y:0,width:1,height:1}
 ]) {
  let bad=false; try { await request('area',area) } catch { bad=true }
  if (!bad) throw Error('bad area accepted');
 }
 await request('area',{x:-20.25,y:120.25,width:620.5,height:400.25});
 await new Promise(resolve=>setTimeout(resolve, 650));
 await request('navigate',{url:base+'/done'});
})();
''' % url)
    log = (p/'host.log').open('w+')
    started=time.perf_counter()
    proc = subprocess.Popen([binary], env={**os.environ,'OWNBROWSE_CEF_UI_DIR':tmp,
        'OWNBROWSE_CEF_FAVORITES':str(p/'snapshot'/'favorites.json'),
        'OWNBROWSE_CEF_FAVORITES_COPY_DIR':str(copy),
        'OWNBROWSE_CEF_SESSION':str(p/'session'/'session.json'),'TMPDIR':tmp}, stdout=log,stderr=log)
    try:
        for _ in range(100):
            if '/done' in hits or proc.poll() is not None: break
            time.sleep(.1)
        ps = subprocess.check_output(['ps','-axo','pid,ppid,command'], text=True)
        renderer=[line for line in ps.splitlines() if str(proc.pid) in line.split()[1:2] and '--type=renderer' in line]
        print('hits',hits,'process status',proc.poll(),'renderer count',len(renderer))
        if '/first' in arrival: print('ms until first HTTP fixture request', round((arrival['/first']-started)*1000,1))
        assert all('--seatbelt-client=' in r for r in renderer), renderer
        assert renderer and all('--no-sandbox' not in r for r in renderer)
        assert '/done' in hits and '/second' in hits and '/site-undefined-undefined' in hits and '/blocked' not in hits and '/wrong-shell' not in hits
        for tab in ('first','second'):
            samples=[(t, *map(int,hit.rsplit('-',1)[1].split('x')))
                     for t,hit in viewports if t < arrival['/done'] and hit.startswith('/viewport/'+tab+'-')]
            # An earlier split sample can be overwritten by a native layout pass.
            default=[(t,w,h) for t,w,h in samples if arrival['/done']-1.45 <= t <= arrival['/done']-.85]
            assert len(default) >= 3 and all(480 <= w <= 580 and 550 <= h <= 650 for _,w,h in default),(tab,default)
            settled=[(t,w,h) for t,w,h in samples if t >= arrival['/done']-.45]
            assert len(settled) >= 3 and settled[-1][0]-settled[0][0] >= .2,(tab,settled)
            assert all((w,h) == (300,401) for _,w,h in settled),(tab,samples)
    finally:
        if proc.poll() is None:
            jxa=f"ObjC.import('AppKit'); $.NSRunningApplication.runningApplicationWithProcessIdentifier({proc.pid}).terminate"
            try:
                subprocess.run(['osascript','-l','JavaScript','-e',jxa],timeout=3,check=True)
                proc.wait(timeout=3)
            except (subprocess.TimeoutExpired, subprocess.CalledProcessError):
                proc.terminate()
                proc.wait(timeout=4)
        else:
            proc.wait(timeout=4)
        log.seek(0)
        print(log.read()[-2000:])
        log.close()
        server.shutdown()
        server.server_close()
        print('exit',proc.returncode)
        assert proc.returncode == 0
        assert (source/'bookmarks.json').read_text() == original, 'source favorites changed'
        assert (source/'state.json').read_text() == session_original, 'source session changed'
        assert json.loads((p/'snapshot'/'favorites.json').read_text())['items'][0]['title'] == 'Saved page'
        assert 'Edited title' in (copy/'favorites-edited.json').read_text()
        assert not list(p.glob('ownbrowse-cef-*')), 'temporary CEF profile remains'
