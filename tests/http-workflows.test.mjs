import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { createServer } from 'node:net';
import { api } from '../src/services/api.ts';
test('HTTP workflow lifecycle, privacy, attachments and persistence', async () => {
const repo=fileURLToPath(new URL('..',import.meta.url));
const dir=await mkdtemp(tmpdir()+'/hr-http-audit-');
const socket=createServer();await new Promise(r=>socket.listen(0,'127.0.0.1',r));const port=socket.address().port;await new Promise(r=>socket.close(r));
const child=spawn(process.execPath,['build/server.cjs'],{cwd:repo,env:{...process.env,NODE_ENV:'test',HR_TEST_STORE:dir+'/store.json',PORT:String(port),INITIAL_ADMIN_EMAIL:'admin@example.test',INITIAL_ADMIN_PASSWORD:'Isolated-Audit-Temporary-938!'},stdio:'ignore'});
const results=[];
// Exercise the real browser API against the isolated test server, including its HTTP method.
// Supply the test session cookie that a browser would normally send automatically.
async function cancelFromClient(id, cookie) {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (input, options = {}) => {
    assert.equal(typeof input, 'string');
    assert.ok(input.startsWith('/api/leave-requests/'));
    const headers = new Headers(options.headers);
    if (cookie) headers.set('Cookie', cookie);
    return originalFetch(new URL(input, `http://127.0.0.1:${port}`), { ...options, headers });
  };
  try { return await api.cancelLeaveRequest(id); }
  finally { globalThis.fetch = originalFetch; }
}
async function check(name,fn){await fn();results.push({name,status:'PASS'});}
async function call(path,method='GET',body,cookie){const r=await fetch(`http://127.0.0.1:${port}${path}`,{method,headers:{'Content-Type':'application/json',...(cookie?{Cookie:cookie}:{})},...(body===undefined?{}:{body:JSON.stringify(body)})});return {status:r.status,cookie:r.headers.get('set-cookie')?.split(';')[0],data:await r.json()};}
async function sign(email,password){const r=await call('/api/auth/login','POST',{identifier:email,password});assert.equal(r.status,200);return r.cookie;}
const request=(date='2026-10-12',extra={})=>({leave_type:'Vacation Leave',start_date:date,end_date:date,reason:'Synthetic audit only',...extra});
try{
 for(let i=0;i<100;i++){try{if((await call('/api/health')).status===200)break;}catch{}await new Promise(r=>setTimeout(r,100));}
 let admin=await sign('admin@example.test','Isolated-Audit-Temporary-938!');
 await call('/api/auth/change-password','POST',{new_password:'Personal-Isolated-Admin-938!'},admin);admin=await sign('admin@example.test','Personal-Isolated-Admin-938!');
 const employees=[];
 for(const email of ['employee@example.test','other@example.test']){const created=await call('/api/employees','POST',{full_name:'Synthetic '+email,email,password:'Isolated-Employee-Temp-938!',department:'Technology',job_title:'Employee',country:'Philippines'},admin);assert.equal(created.status,201);let cookie=await sign(email,'Isolated-Employee-Temp-938!');assert.equal((await call('/api/auth/change-password','POST',{new_password:'Personal-Isolated-Employee-938!'},cookie)).status,200);cookie=await sign(email,'Personal-Isolated-Employee-938!');employees.push({id:created.data.id,cookie});}
 const [employee,other]=employees;
 await check('admin personal leave is scoped, another admin approves and cancellation restores balance',async()=>{
   const myLeave=await call('/api/leave-requests','POST',request('2026-10-14'),admin);assert.equal(myLeave.status,201);const adminId=myLeave.data.employee_id;
   assert.equal((await call(`/api/leave-requests/${myLeave.data.id}/review`,'PATCH',{action:'Approved'},admin)).status,400);
   const second=await call('/api/employees','POST',{full_name:'Synthetic second admin',email:'second-admin@example.test',password:'Second-admin-temporary-938!',role:'admin'},admin);assert.equal(second.status,201);
   let reviewer=await sign('second-admin@example.test','Second-admin-temporary-938!');await call('/api/auth/change-password','POST',{new_password:'Second-admin-personal-938!'},reviewer);reviewer=await sign('second-admin@example.test','Second-admin-personal-938!');
   assert.equal((await call(`/api/leave-requests/${myLeave.data.id}/review`,'PATCH',{action:'Approved'},reviewer)).status,200);
   const own=await call('/api/leave-requests?scope=mine&employee='+employee.id,'GET',undefined,admin);assert.ok(own.data.length>0);assert.ok(own.data.every(r=>r.employee_id===adminId));
   const balances=await call('/api/leave-balances?scope=mine&employee_id='+employee.id,'GET',undefined,admin);assert.ok(balances.data.every(b=>b.employee_id===adminId));assert.equal(balances.data.find(b=>b.leave_type==='Vacation Leave').used_days,1);
   const ledger=await call('/api/leave-transactions?scope=mine&employee_id='+employee.id,'GET',undefined,admin);assert.ok(ledger.data.length>0);assert.ok(ledger.data.every(t=>t.employee_id===adminId));
   assert.equal((await call(`/api/leave-requests/${myLeave.data.id}/cancel`,'PATCH',{},admin)).status,200);
   assert.equal((await call('/api/leave-balances','GET',undefined,admin)).data.find(b=>b.leave_type==='Vacation Leave').used_days,0);
   assert.equal((await call('/api/auth/me','GET',undefined,admin)).data.user.role,'admin');
 });
 await check('anonymous employee directory denied',async()=>assert.equal((await call('/api/employees')).status,401));
 await check('employee administration denied',async()=>assert.equal((await call('/api/settings','PATCH',{company_name:'Unauthorized'},employee.cookie)).status,403));
 await check('photo-free employee list leaves the photo out, and an edit based on an old value is refused',async()=>{
   const photo='data:image/jpeg;base64,U3ludGhldGlj';
   assert.equal((await call(`/api/employees/${employee.id}`,'PATCH',{avatar_url:photo},admin)).status,200);
   for(const cookie of [admin,other.cookie]){
     const full=(await call('/api/employees','GET',undefined,cookie)).data,light=(await call('/api/employees?photos=0','GET',undefined,cookie)).data;
     assert.equal(full.find(e=>e.id===employee.id).avatar_url,photo);assert.equal(light.length,full.length);
     assert.ok(light.every(e=>!('avatar_url' in e)),'left out, not empty');
     assert.deepEqual(light,full.map(({avatar_url,...e})=>e));
   }
   const refused=await call(`/api/employees/${employee.id}`,'PATCH',{job_title:'Newer title',original:{job_title:'Not what is stored'}},admin);
   assert.equal(refused.status,409);assert.match(refused.data.error,/someone else changed the job title/);
   assert.equal((await call('/api/employees?photos=0','GET',undefined,admin)).data.find(e=>e.id===employee.id).job_title,'Employee');
   assert.equal((await call(`/api/employees/${employee.id}`,'PATCH',{avatar_url:''},admin)).data.avatar_url,'');
   const reused=await call('/api/auth/change-password','POST',{current_password:'Personal-Isolated-Employee-938!',new_password:'Personal-Isolated-Employee-938!'},employee.cookie);
   assert.equal(reused.status,400);assert.match(reused.data.error,/different from your current one/);
   assert.equal((await call('/api/auth/me','GET',undefined,employee.cookie)).status,200);
 });
 await check('home address and private contacts are visible only to HR and the employee',async()=>{
   const privateDetails={home_address:'77 Synthetic Lane\nUnit 9\nTestville 4410',personal_email:'private-employee@example.test',personal_phone:'+63 900 000 0000',emergency_contact_name:'Synthetic Guardian',emergency_contact_phone:'+63 900 111 1111',emergency_contact_relationship:'Synthetic Sibling'};
   const saved=await call(`/api/employees/${employee.id}`,'PATCH',privateDetails,admin);
   assert.equal(saved.status,200);assert.equal(saved.data.home_address,privateDetails.home_address);
   const mine=await call('/api/auth/me','GET',undefined,employee.cookie);
   for(const value of Object.values(privateDetails))assert.ok(JSON.stringify(mine.data).includes(JSON.stringify(value).slice(1,-1)),'employee sees own '+value);
   for(const path of ['/api/employees','/api/calendar','/api/celebrations','/api/holiday-coverage','/api/dashboard/personal','/api/auth/me','/api/profile','/api/leave-requests','/api/notifications']){
     const seen=JSON.stringify((await call(path,'GET',undefined,other.cookie)).data);
     for(const needle of ['Synthetic Lane','private-employee@example.test','900 000 0000','Synthetic Guardian','900 111 1111','Synthetic Sibling'])assert.equal(seen.includes(needle),false,`${path} must not expose ${needle} to a colleague`);
   }
   assert.equal((await call(`/api/employees/${employee.id}`,'PATCH',{home_address:'Changed by a colleague'},other.cookie)).status,403);
   assert.equal((await call('/api/employees/personal-details/import','POST',{updates:[{employee_id:employee.id,fields:{home_address:'Imported by a colleague'}}]},other.cookie)).status,403);
   const imported=await call('/api/employees/personal-details/import','POST',{updates:[{employee_id:employee.id,fields:{emergency_contact_relationship:'Synthetic Sibling'}}]},admin);assert.equal(imported.status,200);assert.equal(imported.data.updated,1);
   const photo='data:image/jpeg;base64,'+Buffer.concat([Buffer.from([0xFF,0xD8,0xFF,0xE0]),Buffer.alloc(400,5)]).toString('base64');
   assert.equal((await call('/api/employees/photos/import','POST',{updates:[{employee_id:employee.id,avatar_url:photo}]},other.cookie)).status,403);
   assert.equal((await call('/api/employees/photos/import','POST',{updates:[{employee_id:employee.id,avatar_url:'data:text/html;base64,PGI+'}]},admin)).status,400);
   const photos=await call('/api/employees/photos/import','POST',{updates:[{employee_id:employee.id,avatar_url:photo}]},admin);assert.equal(photos.status,200);assert.equal(photos.data.updated,1);
   assert.equal((await call('/api/employees','GET',undefined,admin)).data.find(e=>e.id===employee.id).avatar_url,photo);
   assert.equal((await call(`/api/employees/${employee.id}`,'PATCH',{home_address:'Changed by myself'},employee.cookie)).status,403);
   assert.equal((await call(`/api/employees/${employee.id}`,'PATCH',{home_address:'x'.repeat(501)},admin)).status,400);
   assert.equal((await call('/api/employees','GET',undefined,admin)).data.find(e=>e.id===employee.id).home_address,privateDetails.home_address);
 });
 let created;
 await check('individual work schedule persists and protects leave deductions',async()=>{
   const schedulePath = `/api/employees/${employee.id}/work-schedule`;
   const schedule = (revision, exceptions, regular_days = null) => ({
     expected_revision: revision, expected_workweek:'Monday to Friday', reason:'Synthetic weekend rotation', regular_days, exceptions,
   });
   const fri = '2026-11-13', sat = '2026-11-14', mon = '2026-11-16';
   const exceptions = [{date:sat,working:true},{date:mon,working:false}];
   assert.equal((await call(schedulePath,'GET',undefined,other.cookie)).status,403);
   assert.equal((await call(schedulePath,'PATCH',schedule(null,exceptions),employee.cookie)).status,403);
   assert.equal((await call(schedulePath,'PATCH',schedule(null,[{date:'2026-02-30',working:true}]),admin)).status,400);
   const original = await call('/api/leave-requests','POST',request(fri,{end_date:sat}),employee.cookie);
   assert.equal(original.status,201);assert.equal(original.data.total_days,1);
   const saved = await call(schedulePath,'PATCH',schedule(null,exceptions),admin);
   assert.equal(saved.status,200);assert.equal(saved.data.pending_requests_affected,1);
   const revision = saved.data.schedule.revision;
   assert.deepEqual((await call('/api/work-schedule','GET',undefined,employee.cookie)).data.schedule.exceptions,exceptions);
   assert.equal((await call('/api/work-schedule','GET',undefined,other.cookie)).data.schedule,null);
   assert.equal((await call(schedulePath,'PATCH',schedule(null,[]),admin)).status,400);
   const listed = (await call('/api/leave-requests','GET',undefined,employee.cookie)).data.find(r=>r.id===original.data.id);
   assert.equal(listed.schedule_changed,true);assert.equal(listed.total_days,1);
   assert.equal((await call(`/api/leave-requests/${original.data.id}/review`,'PATCH',{action:'Approved'},admin)).status,400);
   await cancelFromClient(original.data.id,employee.cookie);
   assert.equal((await call('/api/leave-requests','POST',request(sat),other.cookie)).status,400);
   assert.equal((await call('/api/leave-requests','POST',request(mon),employee.cookie)).status,400);
   assert.equal((await call('/api/leave-requests','POST',request(sat,{expected_schedule_revision:null}),employee.cookie)).status,400);
   const weekendHalf = await call('/api/leave-requests','POST',request(sat,{is_half_day:true,half_day_period:'morning'}),employee.cookie);
   assert.equal(weekendHalf.status,201);assert.equal(weekendHalf.data.total_days,0.5);
   await cancelFromClient(weekendHalf.data.id,employee.cookie);
   const corrected = await call('/api/leave-requests','POST',request(fri,{end_date:mon,expected_schedule_revision:revision,expected_workweek:'Monday to Friday'}),employee.cookie);
   assert.equal(corrected.status,201);assert.equal(corrected.data.total_days,2);
   assert.deepEqual(corrected.data.working_dates,[fri,sat]);
   assert.equal((await call(`/api/leave-requests/${corrected.data.id}/review`,'PATCH',{action:'Approved'},admin)).status,200);
   assert.equal((await call('/api/leave-balances','GET',undefined,employee.cookie)).data.find(b=>b.leave_type==='Vacation Leave').used_days,2);
   assert.match((await call(schedulePath,'PATCH',schedule(revision,[]),admin)).data.error,/affects approved leave/);
   // Approved leave that may already have started is cancelled by HR; employees cannot refund started leave.
   assert.equal((await call(`/api/leave-requests/${corrected.data.id}/cancel`,'PATCH',{},admin)).status,200);
   assert.equal((await call('/api/leave-balances','GET',undefined,employee.cookie)).data.find(b=>b.leave_type==='Vacation Leave').used_days,0);
   const holiday = await call('/api/holidays','POST',{name:'Synthetic Saturday holiday',date:sat,country:'Philippines'},admin);
   assert.equal(holiday.status,201);
   assert.equal((await call('/api/leave-requests','POST',request(sat),employee.cookie)).status,400);
   assert.equal((await call(schedulePath,'PATCH',schedule(revision,[],[0,2,4,6]),admin)).status,200);
   const sunday = await call('/api/leave-requests','POST',request('2026-11-22'),employee.cookie);
   assert.equal(sunday.status,201); await cancelFromClient(sunday.data.id,employee.cookie);
   assert.equal((await call('/api/settings','GET',undefined,admin)).data.workweek,'Monday to Friday');
   const custom = await call('/api/work-schedule','GET',undefined,employee.cookie);
   assert.equal((await call(schedulePath,'PATCH',schedule(custom.data.schedule.revision,[]),admin)).status,200);
   assert.ok((await call('/api/audit-logs','GET',undefined,admin)).data.some(log=>log.action==='Work schedule updated'));
 });
 await check('HTTP leave submission persists Pending',async()=>{created=await call('/api/leave-requests','POST',request('2030-10-14'),employee.cookie);assert.equal(created.status,201);assert.equal(created.data.status,'Pending');assert.deepEqual((await call('/api/leave-requests?status=Pending','GET',undefined,employee.cookie)).data.map(r=>r.id),[created.data.id]);});
 await check('HTTP approval deducts one day',async()=>{assert.equal((await call(`/api/leave-requests/${created.data.id}/review`,'PATCH',{action:'Approved'},admin)).status,200);assert.equal((await call('/api/leave-balances','GET',undefined,employee.cookie)).data.find(b=>b.leave_type==='Vacation Leave').used_days,1);});
 await check('HTTP cancellation refunds one day',async()=>{assert.equal((await cancelFromClient(created.data.id,employee.cookie)).status,'Cancelled');assert.equal((await call('/api/leave-balances','GET',undefined,employee.cookie)).data.find(b=>b.leave_type==='Vacation Leave').used_days,0);});
 await check('HTTP invalid review action denied',async()=>assert.equal((await call(`/api/leave-requests/${created.data.id}/review`,'PATCH',{action:'Invalid'},admin)).status,400));
 await check('HTTP concurrent duplicate submission commits only once',async()=>{const responses=await Promise.all([1,2].map(()=>call('/api/leave-requests','POST',request('2026-10-15'),employee.cookie)));assert.deepEqual(responses.map(r=>r.status).sort(),[201,400]);});
 await check('employee cannot read others balances',async()=>{const r=await call(`/api/leave-balances?employee_id=${other.id}`,'GET',undefined,employee.cookie);assert.ok(r.data.every(b=>b.employee_id===employee.id));});
 await check('employee cannot read others documents',async()=>assert.equal((await call(`/api/admin/employees/${other.id}/documents`,'GET',undefined,employee.cookie)).status,403));
 await check('employee cannot read audit logs',async()=>assert.equal((await call('/api/audit-logs','GET',undefined,employee.cookie)).status,403));
 await check('small document upload and retrieval',async()=>{const r=await call(`/api/admin/employees/${employee.id}/documents`,'POST',{name:'synthetic.txt',category:'Other',file_size:'5 Bytes',file_data:'data:text/plain;base64,aGVsbG8='},admin);assert.equal(r.status,201);const own=await call('/api/my-documents','GET',undefined,employee.cookie);assert.equal(own.data[0].file_data,'data:text/plain;base64,aGVsbG8=');});
 await check('oversized document fails clearly',async()=>{const r=await call(`/api/admin/employees/${employee.id}/documents`,'POST',{name:'synthetic-large.pdf',file_data:'x'.repeat(600001)},admin);assert.equal(r.status,400);assert.match(r.data.error,/450 KB/);});
 await check('settings save and reload',async()=>{assert.equal((await call('/api/settings','PATCH',{company_name:'Synthetic audit company'},admin)).status,200);assert.equal((await call('/api/settings','GET',undefined,admin)).data.company_name,'Synthetic audit company');});
 assert.equal((await call(`/api/employees/${other.id}/leave-balance`,'PATCH',{leave_type:'Medical Leave',allocated_days:10},admin)).status,200);
 const privateLeave=await call('/api/leave-requests','POST',request('2026-10-19',{leave_type:'Medical Leave',end_date:'2026-10-21',reason:'SYNTHETIC_PRIVATE_MEDICAL_REASON',attachment_url:'https://example.test/private-medical'}),other.cookie);
 assert.equal(privateLeave.status,201);assert.equal((await call(`/api/leave-requests/${privateLeave.data.id}/review`,'PATCH',{action:'Approved',admin_note:'SYNTHETIC_PRIVATE_ADMIN_NOTE'},admin)).status,200);
 const holiday=await call('/api/holidays','POST',{name:'Synthetic audit holiday',date:'2026-10-20',country:'Philippines'},admin);assert.equal(holiday.status,201);
 await check('historical usage endpoint protects correction and rejects replay',async()=>{
   const path=`/api/employees/${employee.id}/leave-balance`;
   const payload={leave_type:'Sick Leave',allocated_days:4,historical_usage:{days:1,reason:'Historical opening usage correction',expected:{allocated_days:0,used_days:0}}};
   assert.equal((await call(path,'PATCH',payload,employee.cookie)).status,403);
   assert.equal((await call(path,'PATCH',{...payload,historical_usage:null},admin)).status,400);
   const result=await call(path,'PATCH',payload,admin);assert.equal(result.status,200);assert.equal(result.data.used_days,1);assert.equal(result.data.allocated_days,4);
   assert.equal((await call(path,'PATCH',payload,admin)).status,400);
   const saved=await call('/api/leave-balances','GET',undefined,employee.cookie);assert.equal(saved.data.find(b=>b.leave_type==='Sick Leave').used_days,1);
 });
 await check('HR adds approved leave for an employee over HTTP',async()=>{
   const path='/api/admin/leave-requests';
   const body={employee_id:employee.id,leave_type:'Vacation Leave',start_date:'2026-11-09',end_date:'2026-11-11',reason:'Approved by email before the system'};
   const vacation=async()=>(await call('/api/leave-balances','GET',undefined,employee.cookie)).data.find(b=>b.leave_type==='Vacation Leave').used_days;
   const before=await vacation();
   assert.equal((await call(path,'POST',body,employee.cookie)).status,403);
   assert.equal((await call(path,'POST',body)).status,401);
   assert.equal((await call(path,'POST',{...body,employee_id:'nobody'},admin)).status,400);
   assert.equal((await call(path,'POST',{...body,end_date:'2026-11-01'},admin)).status,400);
   assert.equal(await vacation(),before);
   const added=await call(path,'POST',body,admin);assert.equal(added.status,201);assert.equal(added.data.status,'Approved');assert.equal(added.data.total_days,3);assert.equal(added.data.employee_id,employee.id);
   assert.equal(await vacation(),before+3);
   assert.equal((await call(path,'POST',body,admin)).status,400);
   const mine=await call('/api/leave-requests','GET',undefined,employee.cookie);assert.equal(mine.data.find(r=>r.id===added.data.id).status,'Approved');
   const notes=await call('/api/notifications','GET',undefined,employee.cookie);assert.ok(notes.data.some(n=>n.request_id===added.data.id&&n.title==='Leave Added by HR'));
   assert.equal((await call(`/api/leave-requests/${added.data.id}/cancel`,'PATCH',{reason:'Synthetic clean-up'},admin)).status,200);
   assert.equal(await vacation(),before);
 });
 await check('HR resets leftover emergency and medical days for everyone over HTTP',async()=>{
   const path='/api/admin/case-by-case-allowances';
   assert.equal((await call(`/api/employees/${other.id}/leave-balance`,'PATCH',{leave_type:'Emergency Leave',allocated_days:4},admin)).status,200);
   assert.equal((await call(path,'GET',undefined,employee.cookie)).status,403);
   assert.equal((await call(path)).status,401);
   assert.equal((await call(path+'/reset','POST',{expected_balances:1},employee.cookie)).status,403);
   const listed=await call(path,'GET',undefined,admin);assert.equal(listed.status,200);
   const mine=listed.data.rows.find(r=>r.employee_id===other.id&&r.leave_type==='Emergency Leave');assert.equal(mine.allocated_days-mine.used_days,4);
   assert.equal((await call(path+'/reset','POST',{},admin)).status,400);
   assert.equal((await call(path+'/reset','POST',{expected_balances:listed.data.rows.length+1},admin)).status,400);
   const reset=await call(path+'/reset','POST',{expected_balances:listed.data.rows.length},admin);assert.equal(reset.status,200);assert.equal(reset.data.balances,listed.data.rows.length);
   const after=(await call('/api/leave-balances','GET',undefined,other.cookie)).data.find(b=>b.leave_type==='Emergency Leave');assert.equal(after.allocated_days-after.used_days,0);
   assert.deepEqual((await call(path,'GET',undefined,admin)).data.rows,[]);
   const refused=await call('/api/leave-requests','POST',request('2027-03-08',{leave_type:'Emergency Leave'}),other.cookie);assert.equal(refused.status,400);assert.match(refused.data.error,/arranged with HR case by case/);
 });
 await check('holiday list coverage carries counts only; one holiday carries its team',async()=>{
   const photo='data:image/jpeg;base64,'+Buffer.concat([Buffer.from([0xff,0xd8,0xff,0xe0]),Buffer.alloc(4000,7)]).toString('base64');
   assert.equal((await call('/api/employees/photos/import','POST',{updates:[{employee_id:employee.id,avatar_url:photo}]},admin)).status,200);
   for(const [cookie,query] of [[admin,'?upcoming_only=false'],[employee.cookie,'?upcoming_only=false&view=personal']]){
     const list=await call('/api/holiday-coverage'+query,'GET',undefined,cookie);assert.equal(list.status,200);assert.ok(list.data.length>0);
     for(const item of list.data){
       assert.equal(item.summary_only,true);assert.equal(typeof item.total_employees,'number');assert.equal(typeof item.pcs_required,'number');
       for(const key of ['working_shifts','on_leave_records','pending_shifts','pending_leaves','all_employee_statuses'])assert.deepEqual(item[key],[]);
     }
     assert.equal(JSON.stringify(list.data).includes('data:image'),false);
   }
   const one=await call('/api/holiday-coverage/'+holiday.data.id,'GET',undefined,admin);assert.equal(one.status,200);
   assert.equal(one.data.summary_only,undefined);assert.equal(one.data.all_employee_statuses.length,one.data.total_employees);
   assert.ok(one.data.on_leave_records.some(r=>r.employee_id===other.id));
   const summary=(await call('/api/holiday-coverage?upcoming_only=false','GET',undefined,admin)).data.find(c=>c.holiday.id===holiday.data.id);
   assert.equal(summary.leave_count,one.data.leave_count);assert.equal(summary.total_employees,one.data.total_employees);
 });
 await check('calendar redacts others medical reason',async()=>{const r=await call('/api/calendar','GET',undefined,employee.cookie);assert.equal(JSON.stringify(r.data).includes('SYNTHETIC_PRIVATE_MEDICAL_REASON'),false);});
 await check('admin personal calendar and holiday coverage use employee privacy while admin view stays available',async()=>{
   for(const route of ['/api/calendar?view=personal','/api/holiday-coverage?upcoming_only=false&view=personal','/api/holiday-coverage/'+holiday.data.id+'?view=personal']){
     const r=await call(route,'GET',undefined,admin);assert.equal(r.status,200);assert.equal(JSON.stringify(r.data).includes('SYNTHETIC_PRIVATE_MEDICAL_REASON'),false);assert.equal(JSON.stringify(r.data).includes('SYNTHETIC_PRIVATE_ADMIN_NOTE'),false);
   }
   const all=await call('/api/leave-requests','GET',undefined,admin);assert.ok(all.data.some(r=>r.employee_id===other.id));assert.ok(all.data.some(r=>r.reason==='SYNTHETIC_PRIVATE_MEDICAL_REASON'));
   const docs=await call('/api/my-documents','GET',undefined,admin);assert.ok(docs.data.every(d=>d.employee_id!==employee.id));
 });
 await check('single holiday coverage redacts others medical reason',async()=>{const r=await call('/api/holiday-coverage/'+holiday.data.id,'GET',undefined,employee.cookie);assert.equal(r.status,200);assert.equal(JSON.stringify(r.data).includes('SYNTHETIC_PRIVATE_MEDICAL_REASON'),false);});
 await check('bulk holiday coverage redacts others medical reason',async()=>{const r=await call('/api/holiday-coverage?upcoming_only=false','GET',undefined,employee.cookie);assert.equal(r.status,200);assert.equal(JSON.stringify(r.data).includes('SYNTHETIC_PRIVATE_MEDICAL_REASON'),false);});
 await check('half-day weekend rejected through HTTP',async()=>assert.equal((await call('/api/leave-requests','POST',request('2026-10-24',{is_half_day:true,half_day_period:'morning'}),employee.cookie)).status,400));
 await check('notification ownership and read update',async()=>{const r=await call('/api/notifications','GET',undefined,other.cookie);assert.ok(r.data.some(n=>n.title==='Leave Approved'));const n=r.data[0];assert.equal((await call('/api/notifications/'+n.id+'/read','PATCH',{},other.cookie)).status,200);assert.equal((await call('/api/notifications','GET',undefined,other.cookie)).data.find(x=>x.id===n.id).read,true);});
 await check('private attachment binary download and authorization',async()=>{
   const r=await call('/api/leave-requests','POST',request('2026-10-27',{attachment_name:'note.txt',attachment_data:'data:text/plain;base64,aGVsbG8='}),employee.cookie);assert.equal(r.status,201);assert.match(r.data.attachment_url,/^\/api\/leave-attachments\//);
   for(const cookie of [employee.cookie,admin]){const response=await fetch(`http://127.0.0.1:${port}${r.data.attachment_url}`,{headers:{Cookie:cookie}});assert.equal(response.status,200);assert.equal(await response.text(),'hello');assert.match(response.headers.get('content-disposition'),/^attachment;/);}
   assert.equal((await call(r.data.attachment_url,'GET',undefined,other.cookie)).status,404);assert.equal((await call(r.data.attachment_url)).status,401);
 });
 await check('missing or unsafe document rejected',async()=>{for(const file_data of [undefined,{},'data:text/html;base64,aGVsbG8='])assert.equal((await call(`/api/admin/employees/${employee.id}/documents`,'POST',{name:'bad-file',file_data},admin)).status,400);});
 await check('browser client cancels pending leave without changing PTO and rejects unauthorized or repeated cancellation',async()=>{
   const before=await call('/api/leave-balances','GET',undefined,employee.cookie);
   const pending=await call('/api/leave-requests','POST',request('2026-11-03'),employee.cookie);
   assert.equal(pending.status,201);assert.equal(pending.data.status,'Pending');
   await assert.rejects(()=>cancelFromClient(pending.data.id,other.cookie),/Unauthorized/);
   const cancelled=await cancelFromClient(pending.data.id,employee.cookie);
   assert.equal(cancelled.id,pending.data.id);assert.equal(cancelled.status,'Cancelled');
   const saved=await call('/api/leave-requests?scope=mine','GET',undefined,employee.cookie);
   assert.equal(saved.data.find(r=>r.id===pending.data.id).status,'Cancelled');
   await assert.rejects(()=>cancelFromClient(pending.data.id,employee.cookie),/already been cancelled/);
   await assert.rejects(()=>cancelFromClient('missing-request',employee.cookie),/not found/);
   const after=await call('/api/leave-balances','GET',undefined,employee.cookie);
   assert.deepEqual(after.data.map(b=>[b.id,b.allocated_days,b.used_days]),before.data.map(b=>[b.id,b.allocated_days,b.used_days]));
 });
 await check('bodyless logout works and invalidates session',async()=>{assert.equal((await call('/api/auth/logout','POST',undefined,employee.cookie)).status,200);assert.equal((await call('/api/auth/me','GET',undefined,employee.cookie)).status,401);});
}finally{const exited=new Promise(r=>child.once('exit',r));child.kill();await exited;await rm(dir,{recursive:true,force:true});}
assert.equal(results.length,31);
});
