import http.server, json, os, pathlib, plistlib, subprocess, sys, tempfile, threading, time
if len(sys.argv) != 2:
    raise SystemExit('Usage: python3 macos-smoke.py /path/to/ownbrowse-cef.app')
app=pathlib.Path(sys.argv[1]).resolve()
with (app/'Contents/Info.plist').open('rb') as info:
    binary=app/'Contents/MacOS'/plistlib.load(info)['CFBundleExecutable']
started=None
arrival={}
hits=[]
viewports=[]
class Fixture(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        hits.append(self.path)
        arrival[self.path]=time.perf_counter()
        if self.path == '/redirect':
            self.send_response(302)
            self.send_header('Location', '/landing')
            self.end_headers()
            return
        if self.path.startswith('/viewport/'):
            viewports.append((time.perf_counter(),self.path))
        self.send_response(200)
        self.send_header('Content-Type','text/html')
        if self.path == '/first':
            self.send_header('Set-Cookie','normal_test=1; Path=/; SameSite=Lax')
        self.end_headers()
        self.wfile.write(b"""<!doctype html><script>
        if (['/first','/second'].includes(location.pathname)) {
          fetch('/site-'+(typeof ownbrowse)+'-'+(typeof cefQuery));
          const measure=()=>fetch('/viewport'+location.pathname+'-'+innerWidth+'x'+innerHeight);
          measure();
          addEventListener('resize',measure);
          setInterval(measure, 100);
        }
        if (location.pathname === '/boost-proof') {
          setTimeout(() => {
            const applied = getComputedStyle(document.documentElement).getPropertyValue('--ob-proof').trim() === 'verified';
            fetch(applied ? '/boost-active' : '/boost-inactive');
          }, 250);
        }
        if (location.pathname === '/space-cookie') {
          fetch(document.cookie.includes('normal_test=1') ? '/space-leak' : '/space-isolated');
        }
        if (location.pathname === '/private-test') {
          fetch(document.cookie.includes('normal_test=1') ? '/private-leak' : '/private-isolated');
        }
        if (location.pathname === '/permission-test') {
          addEventListener('DOMContentLoaded', () => {
            const decoration = document.createElement('iframe');
            decoration.onload = () => navigator.geolocation.getCurrentPosition(
              () => fetch('/permission-unexpected'),
              error => fetch(error.code === 1 ? '/permission-denied' : '/permission-unexpected')
            );
            decoration.src = 'http://localhost:' + location.port + '/decoration';
            document.body.append(decoration);
          });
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
    data=p/'cef-data'
    data.mkdir(mode=0o700)
    fixture_home=p/'home'
    fixture_home.mkdir(mode=0o700)
    (p/'index.html').write_text('<!doctype html><title>Ownbrowse synthetic fixture</title><script src=fixture.js defer></script>')
    (p/'fixture.js').write_text(r'''
const base = __FIXTURE_BASE__;
(async () => {
 const {request} = window.ownbrowse;
 const observe = async check => {
  for(let i=0;i<60;i++) {
   if(check(await request('state'))) return;
   await new Promise(resolve=>setTimeout(resolve, 50));
  }
  throw Error('navigation state not observed');
 };
 let start = await request('state');
 if(start.tab!==0 || start.split || start.urls.join(',')!==',') throw Error('bad init');
 const prefs=await request('preferences',{});
 const changed=await request('set_preferences',{...prefs,theme:'light',search:base+'/search?q=%s'});
 if(changed.theme!=='light') throw Error('preferences not accepted');
 if(!(await request('terminal_state',{})).available) throw Error('fixture terminal unavailable');
 const [shellProfile] = await request('terminal_profiles',{});
 if(!shellProfile?.installed || shellProfile.approved) throw Error('fixture profile not reviewable');
 let terminalDenied = false;
 try { await request('terminal_open',{profile:shellProfile.id,space:start.active_space}); } catch { terminalDenied = true; }
 if(!terminalDenied) throw Error('terminal opened without approval');
 await request('terminal_approve',{profile:shellProfile.id,space:start.active_space});
 const term = await request('terminal_open',{profile:shellProfile.id,space:start.active_space});
 await request('terminal_write',{session:term.session,text:"printf '%s%s\\n' CEF-TERM- OK\n"});
 let sawTerminal=false;
 for(let n=0;n<40&&!sawTerminal;n++){
  sawTerminal=(await request('terminal_state',{})).text.includes('CEF-TERM-OK');
  if(!sawTerminal) await new Promise(resolve=>setTimeout(resolve,50));
 }
 if(!sawTerminal) throw Error('terminal command did not execute');
 const revoked = await request('terminal_revoke',{profile:shellProfile.id,space:start.active_space});
 if(revoked.some(p=>p.approved) || (await request('terminal_state',{})).running) throw Error('revocation left a terminal or approval active');
 await request('terminal_close',{session:term.session});
 const favorites = await request('favorites', {});
 const saved = favorites?.items?.[0];
 if(favorites?.format!=='ownbrowse-cef-favorites-v1' || favorites?.folders?.[0]?.name!=='Reading'
    || saved?.url!==base+'/first' || saved.title!=='Saved page' || saved.icon!=='star') throw Error('bad imported favorites');
 const sessions = await request('sessions', {});
 if(sessions?.activeSpace!==7 || sessions.spaces.length!==1
    || sessions.spaces[0].pinnedTabs[0].url!==base+'/first'
    || sessions.spaces[0].tabs[0].url!==base+'/second') throw Error('bad imported session');
 const restored=await request('restore_session',{space:7});
 if(restored.urls.length!==4 || restored.tab!==3 || !restored.navigation[2].sleeping || restored.navigation[2].title!=='Pinned'
    || restored.pinned_tabs.join()!=='false,false,true,false') throw Error('session did not restore lazily');
 await observe(state=>state.navigation[3].url===base+'/second' && state.navigation[2].sleeping);
 await request('select',{tab:2});
 await observe(state=>state.navigation[2].url===base+'/first');
 const sleepingPin=await request('close_tab',{tab:2});
 if(!sleepingPin.pinned_tabs[2] || !sleepingPin.navigation[2].sleeping || sleepingPin.tab===2) throw Error('closed pin did not sleep');
 let archivedPin=false;
 try { await request('reopen_tab',{}); archivedPin=true; } catch {}
 if(archivedPin) throw Error('closed pin was archived');
 await request('set_tab_pinned',{tab:2,pinned:false});
 await request('close_tab',{tab:2});
 await request('close_tab',{tab:2});
 await request('select',{tab:0});
 if(!start.favorites_writable) throw Error('copy not writable');
 const edited = await request('favorite_edit',{op:'updateItem',url:saved.url,title:'Edited title',icon:'note'});
 if(edited.items[0].title!=='Edited title' || edited.items[0].icon!=='note') throw Error('favorite edit not confirmed');
 for(const action of [['navigate',{url:'file:///tmp/fixture'}], ['navigate',{url:'https://user@example.test'}], ['select',{tab:2}], ['set_tab_pinned',{tab:2,pinned:true}], ['set_tab_pinned',{tab:0,pinned:true}], ['unknown',{}]]) {
  let bad=false; try {await request(...action)} catch {bad=true}
  if(!bad) throw Error('bad request accepted');
 }
 await request('navigate',{url:saved.url});
 await observe(state=>state.navigation[0].url===saved.url);
 await request('navigate',{url:base+'/boost-proof'});
 await observe(state=>state.navigation[0].url===base+'/boost-proof');
 await request('approve_boost',{name:'Fixture',url:base+'/boost-proof',css:'html { --ob-proof: verified; }'});
 await new Promise(resolve=>setTimeout(resolve,800));
 await request('revoke_boost',{name:'Fixture',url:base+'/boost-proof'});
 await new Promise(resolve=>setTimeout(resolve,800));
 await request('navigate',{url:saved.url});
 await observe(state=>state.navigation[0].url===saved.url);
 const note = await request('create_note',{name:'20261208-112233-fixture.md',url:saved.url,text:'<b>Note is plain text</b>'});
 const savedNote = await request('note',{name:note.name});
 if(!savedNote.text.startsWith('<b>Note is plain text</b>\n') || !savedNote.text.endsWith(saved.url)) throw Error('missing saved note');
 await request('navigate',{url:base+'/redirect'});
 await observe(state=>state.urls[0]===base+'/redirect' && state.navigation[0].url===base+'/landing' && state.navigation[0].back);
 await request('back',{});
 await observe(state=>state.navigation[0].url===saved.url && state.navigation[0].forward);
 await request('forward',{});
 await observe(state=>state.navigation[0].url===base+'/landing');
 await request('reload',{});
 await new Promise(resolve=>setTimeout(resolve, 200));
 await request('back',{});
 await observe(state=>state.navigation[0].url===saved.url);
 await request('find',{text:'fixture',forward:true,next:false});
 await request('stop_find',{});
 await request('zoom',{step:1});
 await observe(state=>state.navigation[0].zoom>1.05);
 await request('zoom',{step:0});
 await observe(state=>state.navigation[0].zoom===1);
 const recent = await request('history',{query:'landing'});
 if(!recent.some(item=>item.url===base+'/landing')) throw Error('missing committed URL in history');
 const historyPrefs=await request('preferences',{});
 await request('set_preferences',{...historyPrefs,history:false});
 await request('navigate',{url:base+'/history-off'});
 await observe(s=>s.navigation[s.tab].url===base+'/history-off');
 await new Promise(resolve=>setTimeout(resolve,150));
 if((await request('history',{query:'history-off'})).length || !(await request('history',{query:'landing'})).length) throw Error('history preference');
 await request('back',{});
 await observe(s=>s.navigation[s.tab].url===saved.url);
 await request('set_preferences',historyPrefs);
 await request('clear_history',{});
 if((await request('history',{query:'landing'})).length) throw Error('history clear failed');
 const third=await request('new_tab',{});
 if(third.tab!==2 || third.urls.length!==3 || third.navigation.length!==3) throw Error('third tab was not created');
 await request('navigate',{url:base+'/third'});
 await observe(state=>state.navigation[2].url===base+'/third');
 if(!(await request('set_tab_pinned',{tab:2,pinned:true})).pinned_tabs[2]) throw Error('pin not set');
 if((await request('set_tab_pinned',{tab:2,pinned:false})).pinned_tabs[2]) throw Error('pin not cleared');
 const closed=await request('close_tab',{tab:2});
 if(closed.urls.length!==2 || closed.tab>=2) throw Error('third tab did not close');
 const reopened=await request('reopen_tab',{});
 if(reopened.urls.length!==3) throw Error('tab did not reopen');
 await observe(state=>state.navigation[2].url===base+'/third');
 await request('close_tab',{tab:2});
 const normalSpace=(await request('state',{})).active_space;
 const separate=await request('create_space',{name:'Fixture space',private:false});
 if(separate.active_space===normalSpace || separate.urls.length!==1) throw Error('normal space did not start fresh');
 await request('navigate',{url:base+'/space-cookie'});
 await observe(state=>state.navigation[0].url===base+'/space-cookie');
 await new Promise(resolve=>setTimeout(resolve,250));
 await request('switch_space',{space:normalSpace});
 await request('delete_space',{space:separate.active_space});
 const privateTab=await request('new_private_tab',{});
 if(privateTab.active_space===normalSpace || !privateTab.private_tabs[privateTab.tab]) throw Error('private tab is not marked');
 if((await request('terminal_state',{})).available) throw Error('terminal exposed in private tab');
 await request('navigate',{url:base+'/private-test'});
 await observe(state=>state.navigation[state.tab].url===base+'/private-test');
 await new Promise(resolve=>setTimeout(resolve,200));
 if((await request('history',{query:'private-test'})).length) throw Error('private navigation in history');
 let pinnedPrivate=false;
 try { await request('set_tab_pinned',{tab:privateTab.tab,pinned:true}); pinnedPrivate=true; } catch {}
 if(pinnedPrivate) throw Error('private page was pinned');
 await request('switch_space',{space:normalSpace});
 await request('delete_space',{space:privateTab.active_space});
 await request('set_tab_pinned',{tab:0,pinned:true});
 const savedSession=(await request('save_session',{})).spaces[0];
 if(savedSession.pinnedTabs.length!==1 || savedSession.pinnedTabs[0].url!==saved.url
    || savedSession.tabs.some(tab=>tab.url===saved.url || tab.url.includes('private-test'))) throw Error('wrong saved pins');
 await request('search',{query:'two words & more'});
 await observe(state=>state.navigation[state.tab].url===base+'/search?q=two+words+%26+more');
 await request('select',{tab:0});
 await request('navigate',{url:base+'/permission-test'});
 let prompts=[];
 for(let n=0;n<40&&!prompts.length;n++){
  prompts=await request('permissions',{});
  if(!prompts.length) await new Promise(resolve=>setTimeout(resolve,50));
 }
 const prompt=prompts[0];
 if(prompt?.origin!==base || !prompt.permissions.includes('location')) throw Error('permission prompt missing');
 const {id,browser,frame,origin}=prompt;
 let denied=false;
 try { await request('answer_permission',{id,browser,frame,origin:'https://wrong.test',decision:'allow',remember:false}) } catch { denied=true }
 if(!denied) throw Error('cross-origin permission resolution admitted');
 await request('answer_permission',{id,browser,frame,origin,decision:'deny',remember:true});
 const remembered=await request('site_permissions',{});
 if(remembered.origin!==origin || remembered.count!==1) throw Error('decision missing from site settings');
 let refused=false;
 try { await request('revoke_site_permissions',{origin:'https://other.test'}); } catch { refused=true; }
 if(!refused || (await request('site_permissions',{})).count!==1) throw Error('unrelated site changed permissions');
 if((await request('revoke_site_permissions',{origin})).count!==0) throw Error('decision not revoked');
 await new Promise(resolve=>setTimeout(resolve,200));
 await request('back',{});
 await observe(state=>state.navigation[0].url===saved.url);
 await request('select',{tab:1});
 await request('navigate',{url:sessions.spaces[0].tabs[0].url});
 const end = await request('split',{enabled:true});
 if(end.tab!==1 || !end.split || end.navigation[0].url!==base+'/first' || end.urls[1]!==base+'/second') throw Error('bad end');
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
 await new Promise(resolve=>setTimeout(resolve, 1600));
 await request('navigate',{url:base+'/done'});
})().catch(error => window.ownbrowse.request('navigate',{url:base+'/smoke-error/'+encodeURIComponent(String(error))}));
'''.replace('__FIXTURE_BASE__', json.dumps(url)))
    log = (p/'host.log').open('w+',errors='replace')
    started=time.perf_counter()
    fixture_env = {key:value for key,value in os.environ.items() if key not in {'ENV','BASH_ENV','ZDOTDIR'}}
    proc = subprocess.Popen([binary], env={**fixture_env,'HOME':str(fixture_home),'OWNBROWSE_CEF_UI_DIR':tmp,
        'OWNBROWSE_CEF_FAVORITES':str(p/'snapshot'/'favorites.json'),
        'OWNBROWSE_CEF_FAVORITES_COPY_DIR':str(copy),
        'OWNBROWSE_CEF_SESSION':str(p/'session'/'session.json'),
        'OWNBROWSE_CEF_HISTORY':str(p/'history.json'),
        'OWNBROWSE_CEF_TERMINAL_SHELL':'/bin/sh',
        'OWNBROWSE_CEF_DATA_DIR':str(data),'TMPDIR':tmp}, stdout=log,stderr=log)
    try:
        for _ in range(200):
            if '/done' in hits or any(hit.startswith('/smoke-error/') for hit in hits) or proc.poll() is not None: break
            time.sleep(.1)
        ps = subprocess.check_output(['ps','-axo','pid,ppid,command'], text=True)
        renderer=[line for line in ps.splitlines() if str(proc.pid) in line.split()[1:2] and '--type=renderer' in line]
        print('hits',hits,'process status',proc.poll(),'renderer count',len(renderer))
        if '/first' in arrival: print('ms until first HTTP fixture request', round((arrival['/first']-started)*1000,1))
        assert all('--seatbelt-client=' in r for r in renderer), renderer
        assert renderer and all('--no-sandbox' not in r for r in renderer)
        assert '/space-isolated' in hits and '/space-leak' not in hits
        assert '/boost-active' in hits and '/boost-inactive' in hits[hits.index('/boost-active') + 1:]
        assert '/done' in hits and '/second' in hits and '/site-undefined-undefined' in hits and '/blocked' not in hits and '/wrong-shell' not in hits
        assert hits.count('/landing') >= 2, 'reload did not reach fixture'
        assert '/third' in hits, 'third tab did not reach fixture'
        assert '/private-isolated' in hits and '/private-leak' not in hits
        assert '/decoration' in hits and '/permission-denied' in hits and '/permission-unexpected' not in hits
        for tab in ('first','second'):
            samples=[(t, *map(int,hit.rsplit('-',1)[1].split('x')))
                     for t,hit in viewports if t < arrival['/done'] and hit.startswith('/viewport/'+tab+'-')]
            # An earlier split sample can be overwritten by a native layout pass.
            resized=next(t for t,w,h in samples if (w,h) == (300,401))
            default=[(t,w,h) for t,w,h in samples if resized-1 <= t < resized]
            assert len(default) >= 3 and all(480 <= w <= 580 and 550 <= h <= 650 for _,w,h in default),(tab,default)
            settled=[(t,w,h) for t,w,h in samples if t >= resized]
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
        remaining = subprocess.check_output(['ps','-axo','command'], text=True)
        assert str(app / 'Contents') + '/' not in remaining, 'CEF test process remains'
    if proc.returncode == 0:
        assert (source/'bookmarks.json').read_text() == original, 'source favorites changed'
        assert (source/'state.json').read_text() == session_original, 'source session changed'
        assert json.loads((p/'snapshot'/'favorites.json').read_text())['items'][0]['title'] == 'Saved page'
        assert 'Edited title' in (copy/'favorites-edited.json').read_text()
        assert json.loads((data/'preferences.json').read_text())['theme'] == 'light'
        persisted = (data/'spaces'/'session-v1.json').read_text()
        assert 'private-test' not in persisted
        assert [pin['url'] for pin in json.loads(persisted)['spaces'][0]['pinnedTabs']] == [url+'/first']
        assert not list(p.glob('ownbrowse-cef-*')), 'temporary CEF profile remains'
