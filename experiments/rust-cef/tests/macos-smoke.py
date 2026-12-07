import http.server, os, pathlib, subprocess, sys, tempfile, threading, time
if len(sys.argv) != 2:
    raise SystemExit('Usage: python3 macos-smoke.py /path/to/ownbrowse-cef.app')
app=pathlib.Path(sys.argv[1]).resolve()
binary=app/'Contents/MacOS/ownbrowse-cef'
started=None
arrival={}
hits=[]
class Fixture(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        hits.append(self.path)
        arrival[self.path]=time.perf_counter()
        self.send_response(200)
        self.send_header('Content-Type','text/html')
        self.end_headers()
        self.wfile.write(b"""<!doctype html><script>
        if (['/first','/second'].includes(location.pathname)) {
          fetch('/site-'+(typeof ownbrowse)+'-'+(typeof cefQuery));
          const measure=()=>fetch('/viewport'+location.pathname+'-'+innerWidth+'x'+innerHeight);
          measure();
          addEventListener('resize',measure);
        }
        </script>""")
server=http.server.ThreadingHTTPServer(('127.0.0.1',0),Fixture)
threading.Thread(target=server.serve_forever, daemon=True).start()
url=f'http://127.0.0.1:{server.server_port}'
with tempfile.TemporaryDirectory(prefix='ownbrowse-cef-host-smoke-') as tmp:
    p=pathlib.Path(tmp)
    (p/'index.html').write_text('<!doctype html><title>Ownbrowse synthetic fixture</title><script src=fixture.js defer></script>')
    (p/'fixture.js').write_text('''
const base = %r;
(async () => {
 const {request} = window.ownbrowse;
 let start = await request('state');
 if(start.tab!==0 || start.split || start.urls.join(',')!==',') throw Error('bad init');
 for(const action of [['navigate',{url:'file:///tmp/fixture'}], ['navigate',{url:'https://user@example.test'}], ['select',{tab:2}], ['unknown',{}]]) {
  let bad=false; try {await request(...action)} catch {bad=true}
  if(!bad) throw Error('bad request accepted');
 }
 await request('navigate',{url:base+'/first'});
 await request('select',{tab:1});
 await request('navigate',{url:base+'/second'});
 const end = await request('split',{enabled:true});
 if(end.tab!==1 || !end.split || end.urls[0]!==base+'/first' || end.urls[1]!==base+'/second') throw Error('bad end');
 try { await fetch(base + '/blocked') } catch {}
 location.href = base + '/wrong-shell';
 await new Promise(resolve=>setTimeout(resolve, 350));
 if (!(await request('state')).split) throw Error('shell navigated away');
 await request('navigate',{url:base+'/done'});
})();
''' % url)
    log = (p/'host.log').open('w+')
    started=time.perf_counter()
    proc = subprocess.Popen([binary], env={**os.environ,'OWNBROWSE_CEF_UI_DIR':tmp,'TMPDIR':tmp}, stdout=log,stderr=log)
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
            sizes=[tuple(map(int,hit.split('-')[-1].split('x'))) for hit in hits if hit.startswith('/viewport/'+tab+'-')]
            assert any(480 <= w <= 580 and 550 <= h <= 650 for w,h in sizes),(tab,sizes)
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
        assert not list(p.glob('ownbrowse-cef-*')), 'temporary CEF profile remains'
