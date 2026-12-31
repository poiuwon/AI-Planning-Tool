// Run: node tests/planner.test.js   (needs Playwright with Chromium)
const {chromium}=require('playwright'),path=require('path'),assert=require('assert');
const APP='file://'+path.resolve(__dirname,'../index.html');
const NOW='2027-01-01T06:00:00Z'; // a Friday
const T=(id,chunks,o={})=>({id,title:id,priority:'med',chunks,est:chunks,done:0,deadline:null,soft:false,context:'personal',projectId:null,blockers:[],created:1,completed:false,...o});
const base=(tasks,o={})=>({v:6,pristine:false,updatedAt:1,settings:{wakeWd:'08:00',sleepWd:'22:00',wakeWe:'08:00',sleepWe:'22:00',adminMins:0,gcal:false,...o.settings},routine:o.routine||[],events:o.events||[],habits:[{id:'x',label:'x',perWeek:0,dur:30,days:[],windows:[]}],projects:[],tasks,pins:o.pins||[],v:o.v||6});
const E=(date,start,end)=>({id:date+start,label:'busy',date,start,end});
(async()=>{
  const b=await chromium.launch();let n=0;
  const run=async(name,state,fn)=>{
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
  await run('a normal task fills small gaps',base([T('a',6)],{events:fri}),async(p,ch)=>assert.equal((await ch('a')).length,6));
  await run('a block skips gaps that are too short',base([T('a',6,{block:true})],{events:fri}),async(p,ch)=>assert.deepStrictEqual(await ch('a'),['2027-01-02 08:00-11:00']));
  await run('events that touch the 5-minute gaps break a block',base([T('a',4,{block:true})],{events:[E('2027-01-01','08:55','09:00'),E('2027-01-01','10:30','22:00')]}),async(p,ch)=>assert.deepStrictEqual(await ch('a'),['2027-01-02 08:00-10:00']));
  await run('a block stays inside waking hours',base([T('a',4,{block:true})],{events:[E('2027-01-01','08:00','20:30')]}),async(p,ch)=>assert.deepStrictEqual(await ch('a'),['2027-01-02 08:00-10:00']));
  await run('work blocks do not run through lunch',base([T('a',6,{block:true,context:'work'})],{routine:[{id:'w',label:'Work',kind:'work',days:[5],start:'09:00',end:'17:00'},{id:'l',label:'Lunch',kind:'busy',days:[5],start:'11:30',end:'12:00'}]}),async(p,ch)=>assert.deepStrictEqual(await ch('a'),['2027-01-01 12:00-15:00']));
  await run('the daily cap counts every session in a block',base([T('s',4,{priority:'high'}),T('a',6,{block:true})]),async(p,ch)=>assert.match((await ch('a'))[0],/^2027-01-02/));
  await run('a block bigger than the cap gets its own day',base([T('a',10,{block:true}),T('z',1)]),async(p,ch)=>{assert.deepStrictEqual(await ch('a'),['2027-01-01 08:00-13:00']);assert.match((await ch('z'))[0],/^2027-01-02/)});
  await run('a block that never fits is reported, not split',base([T('a',30,{block:true}),T('b',1,{blockers:['a']})]),async(p,ch)=>{assert.deepStrictEqual(await ch('a'),[]);assert.deepStrictEqual(await ch('b'),[]);assert.match(await p.evaluate(()=>statusOf(task('a')).text),/Needs 15h in one go/)});
  await run('tasks that follow a block start after it ends',base([T('a',6,{block:true}),T('b',1,{blockers:['a']})]),async(p,ch)=>assert.deepStrictEqual(await ch('b'),['2027-01-01 11:00-11:25']));
  await run('one pin holds the whole block',base([T('a',6,{block:true}),T('b',8)],{pins:[{id:'p',taskId:'a',date:'2027-01-01',s:600}]}),async(p,ch)=>{assert.deepStrictEqual(await ch('a'),['2027-01-01 10:00-13:00']);assert.ok(!(await ch('b')).some(x=>/01-01 1[012]:/.test(x)))});
  await run('the timer runs for the whole block and completes a study task',base([T('a',6,{block:true,study:true}),T('b',1)]),async(p,ch)=>{
    await p.evaluate(()=>startTimer('a'));assert.equal(await p.evaluate(()=>Math.round(focusLeft(state.timer)/6e4)),180);
    assert.deepStrictEqual(await ch('a'),[]);
    await p.clock.fastForward('01:00:00');assert.equal(await p.evaluate(()=>!!state.timer.chimed),false);
    await p.clock.fastForward('02:00:01');await p.clock.runFor(1000);assert.equal(await p.evaluate(()=>state.timer.chimed),true);
    await p.evaluate(()=>finishSession(180));assert.equal(await p.evaluate(()=>task('a').completed),true)});
  await run('stopping early keeps the remainder in one block',base([T('a',6,{block:true,study:true})]),async(p,ch)=>{await p.evaluate(()=>{startTimer('a');finishSession(60)});const c=await ch('a');assert.equal(c.length,1);assert.equal(await p.evaluate(()=>leftMins(task('a'))),120)});
  await run('old plans pick up blocks from their notes, once',base([T('a',6,{note:'Unbroken 3-hour block; do not split'}),T('b',2)],{v:5}),async(p)=>{
    assert.deepStrictEqual(await p.evaluate(()=>state.tasks.map(t=>!!t.block)),[true,false]);
    await p.evaluate(()=>{openTaskSheet(task('a'))});await p.locator('#tf-block').uncheck();await p.locator('#tf button[type=submit]').click();
    // re-load the saved plan directly: file:// storage does not reliably survive a page reload in headless Chromium
    assert.equal(await p.evaluate(()=>migrate(loadLocal()).tasks.find(t=>t.id==='a').block),false)});
  await run('the task form saves the block setting and note',base([T('a',4)]),async(p,ch)=>{
    await p.evaluate(()=>go('tasks'));await p.locator('.task').click();await p.locator('#tf-block').check();assert.match(await p.locator('#tf-chh').textContent(),/2h without a break/);
    await p.locator('#tf-note').fill('Quiet room <b>');await p.locator('#tf button[type=submit]').click();
    assert.equal((await ch('a')).length,1);assert.equal(await p.locator('.tnote').textContent(),'Quiet room <b>')});
  await run('dragging a block moves and pins all of it',base([T('a',4,{block:true})]),async(p,ch)=>{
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
  await run('overdue personal tasks share one card; work and future ones stay out',plan(slip()),async p=>{
    assert.deepStrictEqual(await p.evaluate(()=>overdueTasks().map(t=>t.id)),['a1','a2','a3']);
    assert.equal(await p.locator('[data-act="catch-up"]').count(),1);assert.equal(await p.locator('#side .alert.wait').count(),1)});
  await run('previewing changes nothing',plan(slip()),async p=>{
    const same=await p.evaluate(()=>{const a=JSON.stringify(state);planCatchup({a1:'done',a2:'drop'},4);return a===JSON.stringify(state)});assert.ok(same)});
  await run('replanning gives new days, keeps fixed deadlines, and can be undone',plan(slip(),{settings:{dailyCap:4}}),async p=>{
    const before=await p.evaluate(()=>JSON.stringify(state.tasks));
    await p.locator('[data-act="catch-up"]').click();await p.locator('#cu-go').click();
    assert.equal(await p.evaluate(()=>overdueTasks().length),0);assert.equal(await p.evaluate(()=>behindInfo().filter(b=>b.t.id!=='hard').length),0);
    assert.equal(await p.evaluate(()=>state.tasks.filter(t=>t.soft&&sched.info[t.id].over).length),0);
    assert.ok(await dl(p,'later')>'2027-01-01T22:30');assert.equal(await dl(p,'hard'),'2027-01-01T09:00');assert.equal(await dl(p,'client'),'2026-12-30T17:00');
    await p.locator('#toast button').click();assert.equal(await p.evaluate(()=>JSON.stringify(state.tasks)),before)});
  await run('done marks the tasks before it; drop frees what depended on it',plan(slip()),async p=>{
    await p.locator('[data-act="catch-up"]').click();
    await p.locator('[data-cu="a2"] [data-v="done"]').click();assert.equal(await p.locator('[data-cu="a1"] [data-v="done"]').getAttribute('aria-pressed'),'true');
    await p.locator('[data-cu="a3"] [data-v="drop"]').click();assert.match(await p.locator('#cu-out').textContent(),/Nothing left to catch up/);
    await p.locator('#cu-go').click();
    assert.deepStrictEqual(await p.evaluate(()=>[task('a1').completed,task('a2').completed,!!task('a3'),task('later').blockers.length]),[true,true,false,0])});
  await run('warns when the pace misses the exam and never aims past it',plan([T('big',20,{...past,deadline:'2026-12-30T22:30',projectId:'P'})],{exam:'2027-01-04T09:00',settings:{dailyCap:4}}),async p=>{
    await p.locator('[data-act="catch-up"]').click();assert.match(await p.locator('#cu-out').textContent(),/Exam: 1 task won’t be finished in time/);
    await p.locator('[data-cap="10"]').click();assert.match(await p.locator('#cu-out').textContent(),/Exam: all done before/);
    await p.locator('[data-cap="4"]').click();await p.locator('#cu-go').click();assert.equal(await dl(p,'big'),'2027-01-04T09:00')});
  await run('the pace you pick becomes the daily limit',plan(slip()),async p=>{
    await p.locator('[data-act="catch-up"]').click();await p.locator('[data-cap="4"]').click();await p.locator('#cu-go').click();
    assert.equal(await p.evaluate(()=>state.settings.dailyCap),4);assert.ok(await p.evaluate(()=>Math.max(...Object.values(sched.chunks.filter(c=>task(c.taskId).context!=='work').reduce((a,c)=>(a[c.key]=(a[c.key]||0)+c.n,a),{})))<=4))});
  await run('sessions worked today count towards the daily limit',base([T('a',6,{block:true,study:true}),T('b',8)]),async p=>{
    const today=()=>p.evaluate(()=>sched.chunks.filter(c=>c.taskId==='b'&&c.key==='2027-01-01').length);
    await p.evaluate(()=>startTimer('a'));assert.equal(await today(),2);await p.evaluate(()=>finishSession(180));assert.equal(await today(),2)});
  console.log(n+' passed');await b.close();
})();
