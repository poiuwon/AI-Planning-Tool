// Run: node tests/planner.test.js   (needs Playwright with Chromium)
const {chromium}=require('playwright'),path=require('path'),assert=require('assert');
const APP='file://'+path.resolve(__dirname,'../index.html');
const NOW='2027-01-01T06:00:00Z'; // a Friday
const T=(id,chunks,o={})=>({id,title:id,priority:'med',chunks,est:chunks,done:0,deadline:null,soft:false,context:'personal',projectId:null,blockers:[],created:1,completed:false,...o});
const base=(tasks,o={})=>({v:6,pristine:false,updatedAt:1,settings:{wakeWd:'08:00',sleepWd:'22:00',wakeWe:'08:00',sleepWe:'22:00',adminMins:0,gcal:false,...o.settings},routine:o.routine||[],events:o.events||[],habits:[{id:'x',label:'x',perWeek:0,dur:30,days:[],windows:[]}],projects:[],tasks,pins:o.pins||[],v:o.v||6});
const E=(date,start,end)=>({id:date+start,label:'busy',date,start,end});
(async()=>{
  const b=await chromium.launch();let n=0;
  const jobs=[],run=(...a)=>jobs.push(a);
  const exec=async(name,state,fn)=>{
    const c=await b.newContext({viewport:{width:1300,height:900},timezoneId:'Europe/London'}),p=await c.newPage(),errs=[];
    p.on('pageerror',e=>errs.push(e.message));await p.route(/^https?:/,r=>r.abort());
    await p.clock.install({time:new Date(NOW)});
    await p.addInitScript(j=>{if(!localStorage.getItem('focusline.v1'))localStorage.setItem('focusline.v1',j)},JSON.stringify(state));
    await p.goto(APP);
    const chunks=id=>p.evaluate(id=>sched.chunks.filter(c=>c.taskId===id).map(c=>`${c.key} ${fmtT(c.start)}-${fmtT(c.end)}`),id);
    try{await fn(p,chunks);assert.deepStrictEqual(errs,[]);n++;console.log('ok  ',name)}catch(e){console.log('FAIL',name,'\n',e.message);process.exitCode=1}
    await c.close();
  };
  const fri=[E('2027-01-01','10:00','20:00')]; // Friday has 2h gaps either side
  run('a normal task fills small gaps',base([T('a',6)],{events:fri}),async(p,ch)=>assert.equal((await ch('a')).length,6));
  run('a block skips gaps that are too short',base([T('a',6,{block:true})],{events:fri}),async(p,ch)=>assert.deepStrictEqual(await ch('a'),['2027-01-02 08:00-11:00']));
  run('events that touch the 5-minute gaps break a block',base([T('a',4,{block:true})],{events:[E('2027-01-01','08:55','09:00'),E('2027-01-01','10:30','22:00')]}),async(p,ch)=>assert.deepStrictEqual(await ch('a'),['2027-01-02 08:00-10:00']));
  run('a block stays inside waking hours',base([T('a',4,{block:true})],{events:[E('2027-01-01','08:00','20:30')]}),async(p,ch)=>assert.deepStrictEqual(await ch('a'),['2027-01-02 08:00-10:00']));
  run('work blocks do not run through lunch',base([T('a',6,{block:true,context:'work'})],{routine:[{id:'w',label:'Work',kind:'work',days:[5],start:'09:00',end:'17:00'},{id:'l',label:'Lunch',kind:'busy',days:[5],start:'11:30',end:'12:00'}]}),async(p,ch)=>assert.deepStrictEqual(await ch('a'),['2027-01-01 12:00-15:00']));
  run('the daily cap counts every session in a block',base([T('s',4,{priority:'high'}),T('a',6,{block:true})]),async(p,ch)=>assert.match((await ch('a'))[0],/^2027-01-02/));
  run('a block bigger than the cap gets its own day',base([T('a',10,{block:true}),T('z',1)]),async(p,ch)=>{assert.deepStrictEqual(await ch('a'),['2027-01-01 08:00-13:00']);assert.match((await ch('z'))[0],/^2027-01-02/)});
  run('a block that never fits is reported, not split',base([T('a',30,{block:true}),T('b',1,{blockers:['a']})]),async(p,ch)=>{assert.deepStrictEqual(await ch('a'),[]);assert.deepStrictEqual(await ch('b'),[]);assert.match(await p.evaluate(()=>statusOf(task('a')).text),/Needs 15h in one go/)});
  run('tasks that follow a block start after it ends',base([T('a',6,{block:true}),T('b',1,{blockers:['a']})]),async(p,ch)=>assert.deepStrictEqual(await ch('b'),['2027-01-01 11:00-11:25']));
  run('one pin holds the whole block',base([T('a',6,{block:true}),T('b',8)],{pins:[{id:'p',taskId:'a',date:'2027-01-01',s:600}]}),async(p,ch)=>{assert.deepStrictEqual(await ch('a'),['2027-01-01 10:00-13:00']);assert.ok(!(await ch('b')).some(x=>/01-01 1[012]:/.test(x)))});
  run('the timer runs for the whole block and completes a study task',base([T('a',6,{block:true,study:true}),T('b',1)]),async(p,ch)=>{
    await p.evaluate(()=>startTimer('a'));assert.equal(await p.evaluate(()=>Math.round(focusLeft(state.timer)/6e4)),180);
    assert.deepStrictEqual(await ch('a'),[]);
    await p.clock.fastForward('01:00:00');assert.equal(await p.evaluate(()=>!!state.timer.chimed),false);
    await p.clock.fastForward('02:00:01');await p.clock.runFor(1000);assert.equal(await p.evaluate(()=>state.timer.chimed),true);
    await p.evaluate(()=>finishSession(180));assert.equal(await p.evaluate(()=>task('a').completed),true)});
  run('stopping early keeps the remainder in one block',base([T('a',6,{block:true,study:true})]),async(p,ch)=>{await p.evaluate(()=>{startTimer('a');finishSession(60)});const c=await ch('a');assert.equal(c.length,1);assert.equal(await p.evaluate(()=>leftMins(task('a'))),120)});
  run('old plans pick up blocks from their notes, once',base([T('a',6,{note:'Unbroken 3-hour block; do not split'}),T('b',2)],{v:5}),async(p)=>{
    assert.deepStrictEqual(await p.evaluate(()=>state.tasks.map(t=>!!t.block)),[true,false]);
    await p.evaluate(()=>{openTaskSheet(task('a'))});await p.locator('#tf-block').uncheck();await p.locator('#tf button[type=submit]').click();
    // re-load the saved plan directly: file:// storage does not reliably survive a page reload in headless Chromium
    assert.equal(await p.evaluate(()=>migrate(loadLocal()).tasks.find(t=>t.id==='a').block),false)});
  run('the task form saves the block setting and note',base([T('a',4)]),async(p,ch)=>{
    await p.evaluate(()=>go('tasks'));await p.locator('.task').click();await p.locator('#tf-block').check();assert.match(await p.locator('#tf-chh').textContent(),/2h without a break/);
    await p.locator('#tf-note').fill('Quiet room <b>');await p.locator('#tf button[type=submit]').click();
    assert.equal((await ch('a')).length,1);assert.equal(await p.locator('.tnote').textContent(),'Quiet room <b>')});
  run('dragging a block moves and pins all of it',base([T('a',4,{block:true})]),async(p,ch)=>{
    const el=p.locator('.chunk');await el.scrollIntoViewIfNeeded();const q=await el.boundingBox();await p.mouse.move(q.x+20,q.y+10);await p.mouse.down();await p.mouse.move(q.x+20,q.y+60,{steps:4});await p.mouse.move(q.x+20,q.y+110,{steps:4});await p.mouse.up();
    const c=await ch('a');assert.equal(c.length,1);assert.notEqual(c[0],'2027-01-01 08:00-10:00');assert.equal(await p.evaluate(()=>state.pins.length),1);assert.equal(await p.evaluate(()=>(sched.chunks[0].end-sched.chunks[0].start)/6e4),120)});

  // ---- catch up ----
  const past={soft:true,study:true,created:1};
  const slip=()=>[
    T('a1',2,{...past,deadline:'2026-12-28T22:30',projectId:'P'}),
    T('a2',2,{...past,deadline:'2026-12-29T22:30',projectId:'P',blockers:['a1']}),
    T('a3',2,{...past,deadline:'2026-12-30T22:30',projectId:'P',blockers:['a2']}),
    T('later',2,{...past,startDate:'2027-01-01',deadline:'2027-01-01T22:30',projectId:'P',blockers:['a3']}),
    T('hard',2,{deadline:'2027-01-01T09:00'}),
    T('client',2,{context:'work',deadline:'2026-12-30T17:00'})];
  const plan=(tasks,o={})=>({...base(tasks,o),projects:[{id:'P',name:'Exam',color:'#fff',deadline:o.exam||'2027-01-20T09:00'}]});
  const dl=(p,id)=>p.evaluate(id=>task(id)&&task(id).deadline,id);
  run('overdue personal tasks share one card; work and future ones stay out',plan(slip()),async p=>{
    assert.deepStrictEqual(await p.evaluate(()=>overdueTasks().map(t=>t.id)),['a1','a2','a3']);
    assert.equal(await p.locator('[data-act="catch-up"]').count(),1);assert.equal(await p.locator('#side .alert.wait').count(),1)});
  run('previewing changes nothing',plan(slip()),async p=>{
    const same=await p.evaluate(()=>{const a=JSON.stringify(state);planCatchup({a1:'done',a2:'drop'},4);return a===JSON.stringify(state)});assert.ok(same)});
  run('replanning gives new days, keeps fixed deadlines, and can be undone',plan(slip(),{settings:{dailyCap:4}}),async p=>{
    const before=await p.evaluate(()=>JSON.stringify(state.tasks));
    await p.locator('[data-act="catch-up"]').click();await p.locator('#cu-go').click();
    assert.equal(await p.evaluate(()=>overdueTasks().length),0);assert.equal(await p.evaluate(()=>behindInfo().filter(b=>b.t.id!=='hard').length),0);
    assert.equal(await p.evaluate(()=>state.tasks.filter(t=>t.soft&&sched.info[t.id].over).length),0);
    assert.ok(await dl(p,'later')>'2027-01-01T22:30');assert.equal(await dl(p,'hard'),'2027-01-01T09:00');assert.equal(await dl(p,'client'),'2026-12-30T17:00');
    await p.locator('#toast button').click();assert.equal(await p.evaluate(()=>JSON.stringify(state.tasks)),before)});
  run('done marks the tasks before it; drop frees what depended on it',plan(slip()),async p=>{
    await p.locator('[data-act="catch-up"]').click();
    await p.locator('[data-cu="a2"] [data-v="done"]').click();assert.equal(await p.locator('[data-cu="a1"] [data-v="done"]').getAttribute('aria-pressed'),'true');
    await p.locator('[data-cu="a3"] [data-v="drop"]').click();assert.match(await p.locator('#cu-out').textContent(),/Nothing left to catch up/);
    await p.locator('#cu-go').click();
    assert.deepStrictEqual(await p.evaluate(()=>[task('a1').completed,task('a2').completed,!!task('a3'),task('later').blockers.length]),[true,true,false,0])});
  run('warns when the pace misses the exam and never aims past it',plan([T('big',20,{...past,deadline:'2026-12-30T22:30',projectId:'P'})],{exam:'2027-01-04T09:00',settings:{dailyCap:4}}),async p=>{
    await p.locator('[data-act="catch-up"]').click();assert.match(await p.locator('#cu-out').textContent(),/Exam: 1 task won’t be finished in time/);
    await p.locator('[data-cap="10"]').click();assert.match(await p.locator('#cu-out').textContent(),/Exam: all done before/);
    await p.locator('[data-cap="4"]').click();await p.locator('#cu-go').click();assert.equal(await dl(p,'big'),'2027-01-04T09:00')});
  run('the pace you pick becomes the daily limit',plan(slip()),async p=>{
    await p.locator('[data-act="catch-up"]').click();await p.locator('[data-cap="4"]').click();await p.locator('#cu-go').click();
    assert.equal(await p.evaluate(()=>state.settings.dailyCap),4);assert.ok(await p.evaluate(()=>Math.max(...Object.values(sched.chunks.filter(c=>task(c.taskId).context!=='work').reduce((a,c)=>(a[c.key]=(a[c.key]||0)+c.n,a),{})))<=4))});
  run('sessions worked today count towards the daily limit',base([T('a',6,{block:true,study:true}),T('b',8)]),async p=>{
    const today=()=>p.evaluate(()=>sched.chunks.filter(c=>c.taskId==='b'&&c.key==='2027-01-01').length);
    await p.evaluate(()=>startTimer('a'));assert.equal(await today(),2);await p.evaluate(()=>finishSession(180));assert.equal(await today(),2)});

  run('part done keeps only the time left, counts the rest, and can be undone',plan([...slip(),T('p1',4,{...past,done:1,deadline:'2026-12-30T22:30',projectId:'P'})]),async p=>{
    const was=await p.evaluate(()=>JSON.stringify(state.tasks));await p.locator('[data-act="catch-up"]').click();const row=p.locator('[data-cu="p1"]');
    assert.equal(await row.locator('.cu-part').isVisible(),false);await row.locator('[data-v="part"]').click();assert.equal(await row.locator('input').inputValue(),'45');
    await row.locator('[data-left="30"]').click();assert.equal(await row.locator('input').inputValue(),'30');assert.equal(await p.evaluate(()=>JSON.stringify(state.tasks)),was);
    await row.locator('input').fill('25');await p.locator('#cu-go').click();
    assert.deepStrictEqual(await p.evaluate(()=>{const t=task('p1');return[t.chunks,t.done,leftMins(t),t.completed,sched.chunks.filter(c=>c.taskId==='p1').length,overdueTasks().length]}),[4,3,25,false,1,0]);
    await p.locator('#toast button').click();assert.equal(await p.evaluate(()=>JSON.stringify(state.tasks)),was)});
  run('part done marks earlier tasks done but never overrides an answer',plan(slip()),async p=>{
    await p.locator('[data-act="catch-up"]').click();const on=id=>p.locator(`[data-cu="${id}"] [data-v][aria-pressed="true"]`).getAttribute('data-v');
    await p.locator('[data-cu="a2"] [data-v="part"]').click();assert.deepStrictEqual([await on('a1'),await on('a2'),await on('a3')],['done','part','todo']);
    await p.locator('[data-cu="a3"] [data-v="done"]').click();assert.deepStrictEqual([await on('a1'),await on('a2'),await on('a3')],['done','part','done']);
    await p.locator('[data-cu-all]').first().click();assert.equal(await on('a2'),'done')});
  run('part done needs a sensible time, and allows longer than planned or a block',plan([...slip(),T('bk',6,{...past,block:true,deadline:'2026-12-30T22:30'})]),async p=>{
    await p.locator('[data-act="catch-up"]').click();const row=id=>p.locator(`[data-cu="${id}"]`);await row('a1').locator('[data-v="part"]').click();
    for(const v of ['','0','-5']){await row('a1').locator('input').fill(v);assert.equal(await p.locator('#cu-go').isDisabled(),true)}
    await row('a1').locator('input').fill('100');await row('bk').locator('[data-v="part"]').click();await row('bk').locator('input').fill('60');await p.locator('#cu-go').click();
    assert.deepStrictEqual(await p.evaluate(()=>[leftMins(task('a1')),task('a1').done,leftMins(task('bk')),sched.chunks.filter(c=>c.taskId==='bk').map(c=>c.len)]),[100,0,60,[60]])});

  // ---- study times ----
  const days=c=>[...new Set(c.map(x=>x.slice(0,10)))];
  const evening=[E('2027-01-01','08:00','21:00')]; // two sessions left on Friday night
  run('without the setting a short task splits overnight',base([T('a',3)],{events:evening,settings:{together:false}}),async(p,ch)=>assert.equal(days(await ch('a')).length,2));
  run('a short task waits for one sitting instead',base([T('a',3)],{events:evening}),async(p,ch)=>assert.deepStrictEqual(await ch('a'),['2027-01-02 08:00-08:25','2027-01-02 08:30-08:55','2027-01-02 09:00-09:25']));
  run('it still splits rather than miss a deadline',base([T('a',3,{deadline:'2027-01-02T08:30'})],{events:evening}),async(p,ch)=>{const c=await ch('a');assert.equal(days(c).length,2);assert.equal(await p.evaluate(()=>sched.info.a.late),false)});
  run('it still splits when one sitting is more than a day away',base([T('a',3)],{events:[...evening,E('2027-01-02','08:30','22:00'),E('2027-01-03','08:00','22:00')]}),async(p,ch)=>assert.deepStrictEqual(days(await ch('a')),['2027-01-01','2027-01-02']));
  run('long tasks still fill the gaps',base([T('a',6)],{events:evening}),async(p,ch)=>assert.equal((await ch('a'))[0],'2027-01-01 21:00-21:25'));
  run('keeping together never breaks the daily limit or double-books',base(Array.from({length:12},(_,i)=>T('t'+i,1+i%4,{created:i})),{settings:{dailyCap:5},events:[E('2027-01-02','09:00','13:15')]}),async p=>{
    const r=await p.evaluate(()=>{const d={};sched.chunks.forEach(c=>d[c.key]=(d[c.key]||0)+c.n);return{max:Math.max(...Object.values(d)),n:sched.chunks.length,u:new Set(sched.chunks.map(c=>c.start)).size}});assert.deepStrictEqual(r,{max:5,n:30,u:30})});
  run('personal sessions and blocks respect the latest finish; work does not',base([T('a',3),T('b',4,{block:true}),T('w',2,{context:'work'})],{events:[E('2027-01-01','08:00','20:00'),E('2027-01-02','08:00','20:00')],routine:[{id:'w',label:'Work',kind:'work',days:[0],start:'21:00',end:'22:00'}],settings:{studyEnd:'21:00'}}),async(p,ch)=>{
    const all=[...await ch('a'),...await ch('b')];assert.ok(all.length&&all.every(x=>x.slice(-5)<='21:00'),all.join());assert.match((await ch('w'))[0],/21:00-21:25/)});
  run('nothing personal lands on a rest day, except a pin',base([T('a',20),T('p',1)],{settings:{restDays:[6]},pins:[{id:'q',taskId:'p',date:'2027-01-02',s:600}]}),async(p,ch)=>{assert.ok(!days(await ch('a')).includes('2027-01-02'));assert.deepStrictEqual(await ch('p'),['2027-01-02 10:00-10:25'])});
  run('the settings save, and warn when an exam no longer fits',plan([T('big',20,{projectId:'P'})],{exam:'2027-01-04T07:00'}),async p=>{
    await p.evaluate(()=>go('routine'));assert.match(await p.locator('#exam-check').textContent(),/all done before/);
    await p.locator('[data-act="rest-day"][data-d="0"]').click();await p.locator('[data-act="rest-day"][data-d="6"]').click();
    assert.match(await p.locator('#exam-check').textContent(),/won’t be finished in time/);
    await p.locator('#s-se').selectOption('21:00');
    assert.deepStrictEqual(await p.evaluate(()=>{const S=loadLocal().settings;return[S.restDays,S.studyEnd]}),[[0,6],'21:00'])});
  // ---- exam readiness ----
  const S=(id,date,got,topics=[],o={})=>({id,projectId:'P',taskId:null,title:id,date,got,of:100,at:1,topics:topics.map(([name,got,of])=>({name,got,of})),...o});
  const exam=(tasks,scores=[],o)=>({...plan(tasks,o),scores});
  const mark=T('m',1,{title:'Mark Practice Test 1; parts under 60% to the fix list',projectId:'P',study:true});
  run('finishing a marking task asks for the score, and undo takes it back',exam([mark,T('pen',2,{title:'Pensions: rework notes',projectId:'P'})]),async p=>{
    await p.evaluate(()=>completeWithUndo(task('m')));assert.equal(await p.locator('#sc-n').inputValue(),'Practice Test 1');
    await p.locator('#toast button').click();assert.deepStrictEqual(await p.evaluate(()=>[sheetOpen(),task('m').completed]),[false,false]);
    await p.evaluate(()=>{startTimer('m');finishSession(25)});assert.equal(await p.locator('#sc').count(),1);
    await p.locator('[data-add="Pensions"]').click();await p.locator('[data-k=g]').fill('9');await p.locator('[data-k=o]').fill('20');
    await p.locator('#sc button[type=submit]').click();
    const s=await p.evaluate(()=>loadLocal().scores);assert.equal(s.length,1);assert.deepStrictEqual([s[0].taskId,s[0].got,s[0].of,s[0].topics],['m',9,20,[{name:'Pensions',got:9,of:20}]]);
    assert.equal(await p.evaluate(()=>pendingScore('P')),null)});
  run('ordinary tasks do not ask for a score',exam([T('a',1,{title:'Practice Test 1, timed',projectId:'P'}),T('b',1,{title:'Marketing plan for the test',projectId:'P'})]),async p=>{
    await p.evaluate(()=>{completeWithUndo(task('a'));completeWithUndo(task('b'))});assert.equal(await p.evaluate(()=>sheetOpen()),false)});
  run('impossible marks are refused',exam([T('a',1)]),async p=>{
    await p.evaluate(()=>openScoreSheet('P'));const save=()=>p.locator('#sc button[type=submit]').click(),n=()=>p.evaluate(()=>state.scores.length);
    await save();assert.equal(await n(),0);await p.locator('#sc-g').fill('120');await p.locator('#sc-o').fill('100');await save();assert.equal(await n(),0);
    await p.locator('#sc-g').fill('0');await save();assert.equal(await n(),1)});
  run('topics use the last two tests that covered them, weakest first',exam([T('a',1)],[S('1','2026-12-01',50,[['Tax',0,10],['Trusts',9,10]]),S('2','2026-12-08',55,[['tax',4,10]]),S('3','2026-12-15',60,[['Tax',8,20]])]),async p=>
    assert.deepStrictEqual(await p.evaluate(()=>topicStats('P').map(t=>[t.name,Math.round(t.pct),t.n])),[['Tax',40,2],['Trusts',90,1]]));
  run('extra practice lands before the next paper, once, and can be undone',exam([T('paper',2,{title:'Practice Test 2, timed',projectId:'P',deadline:'2027-01-09T22:30',startDate:'2027-01-09'})],[S('1','2026-12-31',50,[['Tax <b>',3,10],['Trusts',9,10]])]),async p=>{
    await p.evaluate(()=>openReadySheet('P'));assert.equal(await p.locator('[data-act="add-practice"]').count(),1);await p.locator('[data-act="add-practice"]').click();
    assert.deepStrictEqual(await p.evaluate(()=>{const t=state.tasks.find(t=>t.topic);return[t.title,t.chunks,t.deadline,sched.info[t.id].over]}),['Extra practice: Tax <b>',4,'2027-01-08T22:30',false]);
    assert.equal(await p.locator('[data-act="add-practice"]').count(),0);
    await p.locator('#toast button').click();assert.equal(await p.evaluate(()=>state.tasks.length),1);assert.equal(await p.locator('[data-act="add-practice"]').count(),1)});
  run('you are warned when extra practice pushes work past the exam',exam([T('a',8,{projectId:'P',deadline:'2027-01-02T09:00'})],[S('1','2026-12-31',30,[['Tax',1,10]])],{exam:'2027-01-02T09:00'}),async p=>{
    await p.evaluate(()=>openReadySheet('P'));await p.locator('[data-act="add-practice"]').click();assert.match(await p.locator('#toast span').textContent(),/no longer fits before the exam/)});
  run('scores can be edited, deleted and restored, and go with their project',exam([T('a',1)],[S('1','2026-12-01',50),S('2','2026-12-08',70)]),async p=>{
    await p.evaluate(()=>openReadySheet('P'));assert.equal(await p.locator('.trend .pt').count(),2);await p.locator('.trend .pt').first().hover();assert.match(await p.locator('.tip').textContent(),/^50%/);
    await p.locator('[data-act="edit-score"]').first().click();await p.locator('#sc-g').fill('40');await p.locator('#sc button[type=submit]').click();
    assert.match(await p.locator('#ready').textContent(),/20 points below your 60% target/);
    await p.locator('[data-act="edit-score"]').first().click();await p.locator('[data-act="del-score"]').click();assert.equal(await p.evaluate(()=>state.scores.length),1);
    await p.locator('#toast button').click();assert.equal(await p.evaluate(()=>state.scores.length),2);
    await p.locator('#rd-t').selectOption('70');assert.equal(await p.evaluate(()=>loadLocal().projects[0].target),70);
    await p.evaluate(()=>{const b=document.createElement('button');b.dataset.act='del-project';b.dataset.id='P';document.body.append(b);b.click()});assert.equal(await p.evaluate(()=>state.scores.length),0)});
  // ---- backup and restore ----
  const fs=require('fs');
  const mine=()=>exam([T('a',3,{title:'Read <b>"chapter"</b> & notes',projectId:'P'}),T('z',1,{completed:true,created:5e7})],[S('1','2026-12-01',50)]);
  const strip=()=>{const {updatedAt,lastBackup,inboxDone,plans,timer,...o}=state;return JSON.stringify(o)};
  const paste=async(p,text)=>{await p.evaluate(()=>openRestoreSheet());await p.locator('#bk-t').fill(text)};
  run('a saved backup file brings back everything, and can be undone',mine(),async p=>{
    await p.evaluate(()=>go('routine'));const was=await p.evaluate(strip);
    const [d]=await Promise.all([p.waitForEvent('download'),p.locator('[data-act="backup-save"]').click()]);assert.match(d.suggestedFilename(),/^focusline-backup-2027-01-01-0600\.json$/);
    const buffer=fs.readFileSync(await d.path());assert.ok(await p.evaluate(()=>loadLocal().lastBackup)>0);
    await p.evaluate(()=>{state.tasks=[];state.scores=[];state.settings.dailyCap=3;save();refresh()});const wiped=await p.evaluate(strip);
    await p.locator('[data-act="backup-open"]').click();await p.locator('#bk-f').setInputFiles({name:'b.json',mimeType:'application/json',buffer});
    await p.locator('#bk-go:not([disabled])').click();assert.equal(await p.evaluate(strip),was);assert.equal(await p.evaluate(()=>loadLocal().tasks.length),2);
    await p.locator('#toast button').click();assert.equal(await p.evaluate(strip),wiped)});
  run('checking a backup changes nothing; raw and older plans are accepted',mine(),async p=>{
    const same=await p.evaluate(()=>{const a=JSON.stringify(state),old={...JSON.parse(a),v:5};const x=readBackup(JSON.stringify(old)),y=readBackup(JSON.stringify({json:a,at:1}));return a===JSON.stringify(state)&&x.state.v===6&&y.state.tasks.length===2});assert.ok(same)});
  run('broken, foreign, newer and unsafe backups are refused',mine(),async p=>{
    const full=await p.evaluate(()=>backupText()),mod=f=>{const d=JSON.parse(full);f(d.state);return JSON.stringify(d)};
    for(const [text,re] of [[full.slice(0,-40),/complete/],['{"a":1}',/isn’t a Focusline backup/],['null',/isn’t a Focusline/],[mod(s=>s.v=99),/newer version/],[mod(s=>s.tasks[0].id='x" onclick="hack()'),/damaged/],[mod(s=>s.projects[0].color='red"><img src=x>'),/damaged/],[mod(s=>s.tasks[0].chunks='lots'),/damaged/],[mod(s=>s.tasks[1].id='a'),/damaged/],[mod(s=>s.tasks[0].deadline=5),/damaged/]]){
      await paste(p,text);assert.match(await p.locator('#bk-p').textContent(),re);assert.equal(await p.locator('#bk-go').isDisabled(),true)}
    assert.equal(await p.evaluate(()=>state.tasks.length),2)});
  run('a restore waits for a running session',mine(),async p=>{
    const full=await p.evaluate(()=>backupText());await p.evaluate(()=>startTimer('a'));await paste(p,full);await p.locator('#bk-go').click();
    assert.match(await p.locator('#toast span').textContent(),/Finish or stop/);assert.ok(await p.evaluate(()=>!!state.timer))});
  run('inside Claude the file goes through its save prompt; no is respected',mine(),async p=>{
    await p.evaluate(()=>{window.sent=[];downloads={save:async r=>{sent.push(r);if(window.no)throw{code:window.no}}};go('routine')});
    await p.evaluate(()=>{window.no='declined';return saveBackup()});assert.equal(await p.evaluate(()=>state.lastBackup),undefined);
    await p.evaluate(()=>{window.no='unavailable';return saveBackup()});assert.equal(await p.evaluate(()=>readBackup($('#bk-out').value).state.tasks.length),2);
    await p.evaluate(()=>{closeSheet();window.no='';return saveBackup()});assert.ok(await p.evaluate(()=>state.lastBackup>0&&readBackup(sent[2].data).state.tasks.length===2))});
  // ---- Google Calendar ----
  // a stand-in connector: `data` maps a stretch's start day to its pages, or to an error code
  const cal=(p,data)=>p.evaluate(async data=>{
    window.calls=[];window.watches=[];window.data=data;
    const read=i=>{const v=window.data[i.startTime.slice(0,10)]||[[]];if(typeof v==='string')throw{code:v};const n=+(i.pageToken||0);
      return{payload:{events:v[n].map(([id,a,b,o])=>({id,summary:id,...(a.length===10?{start:{date:a},end:{date:b}}:{start:{dateTime:a},end:{dateTime:b}}),...o})),...(v[n+1]?{nextPageToken:String(n+1)}:{})}}};
    window.claude={use:async()=>({watchTool:(s,t,i,h)=>{const go=()=>{let r;try{r=read(i)}catch(e){h({type:'error',error:e});return}h({type:'data',result:r})};watches.push(go);setTimeout(go,0)},
      callTool:async(s,t,i)=>{calls.push(i);if(window.pageFail)throw{code:'upstream_error'};return read(i)}})};
    await initGcal()},data);
  const settle=async p=>{for(let i=0;i<3;i++){await p.clock.runFor(50);await p.evaluate(()=>Promise.resolve())}};
  const gc=(o={})=>base([T('far',2,{startDate:'2027-02-14',deadline:'2027-02-20T22:00'})],{settings:{gcal:true},...o});
  const D1='2027-01-01',D2='2027-01-31',D3='2027-03-02',D4='2027-04-01';
  run('events months ahead are kept free',gc(),async(p,ch)=>{
    assert.equal((await ch('far'))[0],'2027-02-14 08:00-08:25');
    await cal(p,{[D2]:[[['party','2027-02-14T08:00:00Z','2027-02-14T12:00:00Z']]]});await settle(p);
    assert.equal((await ch('far'))[0],'2027-02-14 12:00-12:25');assert.equal(await p.evaluate(()=>watches.length),4);assert.match(await p.evaluate(()=>gcalStatusText()),/1 event in the next 4 months/)});
  run('stretches join up across the clock change, and shared events count once',gc(),async p=>{
    const x=['late','2027-01-30T22:00:00Z','2027-01-31T02:00:00Z'];await cal(p,{[D1]:[[x]],[D2]:[[x]]});await settle(p);
    assert.deepStrictEqual(await p.evaluate(()=>gcal.parts.map(q=>[q.input.startTime,q.input.endTime])),[[D1,D2],[D2,D3],[D3,D4],[D4,'2027-05-01']].map(q=>q.map(d=>d+'T00:00:00')));
    assert.deepStrictEqual(await p.evaluate(()=>gcal.events.map(e=>[e.date,e.s,e.e])),[['2027-01-30',1320,1440],['2027-01-31',0,120]])});
  run('a very busy month is read page by page',gc(),async p=>{
    await cal(p,{[D1]:[[['a','2027-01-05T09:00:00Z','2027-01-05T10:00:00Z']],[['b','2027-01-06T09:00:00Z','2027-01-06T10:00:00Z']],[['c','2027-01-07T09:00:00Z','2027-01-07T10:00:00Z']]]});await settle(p);
    assert.deepStrictEqual(await p.evaluate(()=>gcal.events.map(e=>e.label)),['a','b','c']);assert.equal(await p.evaluate(()=>gcalReach().all),true)});
  run('gaps are admitted, not hidden',gc(),async p=>{
    await cal(p,{[D1]:[[['a','2027-01-05T09:00:00Z','2027-01-05T10:00:00Z']]],[D3]:'server_unavailable'});await settle(p);
    assert.match(await p.evaluate(()=>gcalStatusText()),/1 event · only read as far as Mon 1 Mar/);
    await p.evaluate(D3=>{delete data[D3];watches.forEach(w=>w())},D3);await settle(p);assert.match(await p.evaluate(()=>gcalStatusText()),/next 4 months/);
    await p.evaluate(D1=>{data[D1]=[[],[]];window.pageFail=true;watches[0]()},D1);await settle(p);assert.match(await p.evaluate(()=>gcalStatusText()),/some events couldn’t be read/)});
  run('without permission only one request is made, and lost access clears the events',gc(),async p=>{
    await cal(p,{[D1]:'approval_required'});await settle(p);assert.deepStrictEqual(await p.evaluate(()=>[watches.length,gcal.status]),[1,'approval_required']);
    await p.evaluate(D1=>{data[D1]=[[['a','2027-01-05T09:00:00Z','2027-01-05T10:00:00Z']]];return gcalConnect()},D1);await settle(p);assert.deepStrictEqual(await p.evaluate(()=>[watches.length,gcal.events.length]),[4,1]);
    await p.evaluate(D3=>{data[D3]='needs_reauth';watches[2]()},D3);assert.deepStrictEqual(await p.evaluate(()=>[gcal.events.length,gcal.status]),[0,'needs_reauth'])});
  run('turning calendar blocking off sticks, and on brings events straight back',gc(),async p=>{
    await cal(p,{[D1]:[[['a','2027-01-05T09:00:00Z','2027-01-05T10:00:00Z']]]});await settle(p);await p.evaluate(()=>go('routine'));const box=p.locator('[data-set="gcal"]'),n=()=>p.evaluate(()=>gcal.events.length);
    await box.uncheck();await p.evaluate(()=>watches.forEach(w=>w()));await settle(p);assert.equal(await n(),0);await box.check();assert.equal(await n(),1)});
  const trip=[['Trip','2027-01-30','2027-02-02']];
  run('a busy all-day event keeps every day of it free, across stretches',{...gc(),tasks:[T('a',2,{startDate:'2027-01-30',deadline:'2027-02-10T22:00'}),T('w',1,{startDate:'2027-01-30',deadline:'2027-02-10T17:00',context:'work'})],routine:[{id:'w',label:'Work',kind:'work',days:[1,2,3],start:'09:00',end:'17:00'}]},async(p,ch)=>{
    assert.equal((await ch('a'))[0].slice(0,10),'2027-01-30');assert.equal((await ch('w'))[0].slice(0,10),'2027-02-01');
    await cal(p,{[D1]:[trip],[D2]:[trip]});await settle(p);
    assert.deepStrictEqual(await p.evaluate(()=>gcal.events.map(e=>[e.date,e.all])),[['2027-01-30',true],['2027-01-31',true],['2027-02-01',true]]);
    assert.equal((await ch('a'))[0].slice(0,10),'2027-02-02');assert.equal((await ch('w'))[0].slice(0,10),'2027-02-02');assert.match(await p.evaluate(()=>gcalStatusText()),/· 1 event in/)});
  run('all-day events marked Free are named, and block only if you ask',gc(),async p=>{
    await cal(p,{[D1]:[[['Exam <b>','2027-01-08','2027-01-09',{transparency:'transparent'}],['Mum','2027-01-09','2027-01-10',{eventType:'BIRTHDAY'}],['Leave','2027-01-11','2027-01-12'],['Maybe','2027-01-13T09:00:00Z','2027-01-13T10:00:00Z',{availability:'AVAILABILITY_FREE'}]]]});await settle(p);
    const days=()=>p.evaluate(()=>gcal.events.map(e=>e.date));assert.deepStrictEqual(await days(),['2027-01-11']);
    await p.evaluate(()=>go('routine'));assert.match(await p.locator('#gc-free').textContent(),/marked “Free”: Exam <b>\./);
    await p.locator('#s-ga').selectOption('all');assert.deepStrictEqual(await days(),['2027-01-08','2027-01-11']);assert.equal(await p.locator('#gc-free').count(),0);
    await p.locator('#s-ga').selectOption('off');assert.deepStrictEqual(await days(),[])});
  run('an all-day event sits in the day heading and one day can be removed',gc(),async p=>{
    await cal(p,{[D1]:[[['Away','2026-12-01','2027-01-03'],['Call','2027-01-01T10:00:00Z','2027-01-01T11:00:00Z']]]});await settle(p);
    assert.equal(await p.locator('.dh .ad').count(),6);assert.equal(await p.locator('.col .gc').count(),1);
    await p.locator('.dh.today .ad').click();assert.match(await p.locator('#sheet').textContent(),/All day/);await p.locator('[data-act="gcal-hide"]').click();
    assert.equal(await p.locator('.dh.today .ad').count(),0);assert.equal(await p.locator('.dh .ad').count(),5)});
  const desktop=(p,perm)=>p.evaluate(async perm=>{
    window.said=[];window.trays=[];const st={notifications:perm,'menu-bar':perm};
    window.claude={use:async n=>n==='desktop'?{notification:{show:async o=>{said.push(o.body)}},tray:{set:async o=>{trays.push(o);return true}},window:{show:async()=>{}},app:{dock:{setIcon:async()=>({written:true})}},
      permissions:{state:async()=>({...st}),request:async()=>{st.notifications=st['menu-bar']='granted';return{...st}}}}:null};
    await initDesktop()},perm);
  const wait=async(p,min)=>{for(let i=0;i<min*3;i++){await p.clock.runFor(20000);await p.evaluate(()=>Promise.resolve())}};
  run('the laptop app names each task once, and is silent while a timer runs',base([T('a',3,{priority:'high',deadline:'2027-01-01T20:00'}),T('b',2,{deadline:'2027-01-02T20:00'})]),async p=>{
    await desktop(p,'granted');const first=await p.evaluate(()=>+new Date(sched.chunks[0].start));
    await p.evaluate(()=>{deskKeep({morning:dayKey(new Date())})});
    await p.clock.setSystemTime(first-7*6e4);await p.evaluate(()=>refresh());await wait(p,1);assert.equal(await p.evaluate(()=>said.length),0);
    await wait(p,3);assert.equal(await p.evaluate(()=>said.length),1);assert.match(await p.evaluate(()=>said[0]),/^At \d\d:\d\d: a \(/);
    await wait(p,40);assert.equal(await p.evaluate(()=>said.filter(x=>/: a /.test(x)).length),1);
    assert.match(await p.evaluate(()=>trays.at(-1).title),/^\d\d:\d\d a$/);
    await p.evaluate(()=>{localStorage.removeItem(DK);deskKeep({morning:dayKey(new Date())});said.length=0;startTimer('b')});await wait(p,2);
    assert.equal(await p.evaluate(()=>said.length),0);assert.match(await p.evaluate(()=>trays.at(-1).title),/^2\dm left$/)});
  run('the morning summary comes once a day and names what is late',base([T('a',2,{deadline:'2026-12-20T20:00',soft:true}),T('b',2)]),async p=>{
    await p.clock.setSystemTime(new Date('2027-01-02T07:00:00Z'));await p.evaluate(()=>{refresh()});await desktop(p,'granted');
    await p.evaluate(()=>{state.settings.deskNext=false});await wait(p,2);assert.equal(await p.evaluate(()=>said.length),0);
    await p.clock.setSystemTime(new Date('2027-01-02T09:30:00Z'));await p.evaluate(()=>refresh());await wait(p,3);
    assert.equal(await p.evaluate(()=>said.length),1);assert.match(await p.evaluate(()=>said[0]),/^Today: 4 sessions\. .*1 to catch up\.$/)});
  run('notifications wait for a click, then confirm with the day',base([T('a',2)]),async p=>{
    await desktop(p,'prompt');await wait(p,2);assert.equal(await p.evaluate(()=>said.length+trays.length),0);
    await p.locator('#side [data-act="desk-on"]').click();await p.evaluate(()=>Promise.resolve());await p.clock.runFor(100);
    assert.equal(await p.evaluate(()=>said.length),1);assert.equal(await p.locator('#side [data-act="desk-on"]').count(),0);
    await p.evaluate(()=>go('routine'));assert.match(await p.locator('#desk-card').textContent(),/Notifications are on/)});
  run('a window left open never saves over newer changes',base([T('a',2)]),async p=>{
    const r=await p.evaluate(async()=>{const newer=JSON.parse(JSON.stringify(state));newer.updatedAt=Date.now()+1e6;newer.tasks[0].title='changed on phone';newer.log=[{taskId:'a',start:1,mins:5}];
      let doc={json:JSON.stringify(newer)},sets=0;store.ref={get:async()=>({data:()=>doc}),set:async d=>{sets++;doc=d}};store.ready=true;
      state.log=[{taskId:'a',start:1,mins:5}];save({auto:true});await pushRemote();const a=[sets,state.tasks[0].title];
      state.updatedAt=newer.updatedAt+1;state.tasks[0].title='mine';await pushRemote();return[...a,sets,JSON.parse(doc.json).tasks[0].title]});
    assert.deepStrictEqual(r,[0,'changed on phone',1,'mine'])});
  run('the week copy for the phone message holds times, titles and what is late',base([T('a',2,{deadline:'2026-12-20T20:00',soft:true})]),async p=>{
    const b=await p.evaluate(async()=>{let d=null,n=0;state.log=[{taskId:'a',start:1,mins:5}];store.ready=true;store.brief={set:async x=>{d=x;n++}};await pushBrief();await pushBrief();return{...d,n}});
    assert.equal(b.n,1);assert.equal(b.days.length,7);assert.equal(b.overdue,1);const all=b.days.flatMap(x=>x.items);assert.equal(all.length,1);assert.equal(all[0].title,'a');assert.match(all[0].from,/^\d\d:\d\d$/)});
  await Promise.all(Array.from({length:4},async()=>{while(jobs.length)await exec(...jobs.shift())}));
  console.log(n+' passed');await b.close();
})();
