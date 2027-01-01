import { getSetting, setSetting } from "./storage.js";
const KEY="studyFlowTodoTasksV1";
const SAMPLE_IDS=new Set(["os-daily-plan","analysis-daily-plan","todo-os-daily-2027","todo-analysis-daily-2027"]);
let tasks=[],selectedDay="",datePickerField="",datePickerMonth="",timelineView="week",timelineMonth="";
const DRAFT_KEY="studyFlowTodoDraftSession";
const pad=n=>String(n).padStart(2,"0");
function defaultDraft(){const d=today();return {title:"",subject:"",repeat:"once",date:d,endDate:shift(d,10),priority:"medium",allDay:true};}
function readDraft(){try{const raw=sessionStorage.getItem(DRAFT_KEY);return raw?{...defaultDraft(),...JSON.parse(raw)}:defaultDraft();}catch{return defaultDraft();}}
let draft=readDraft();
function persistDraft(){try{sessionStorage.setItem(DRAFT_KEY,JSON.stringify(draft));}catch{}}
export function captureTodoDraft(target){
 const form=target?.closest?.("[data-todo-form]");if(!form)return false;
 const data=new FormData(form);
 draft={title:String(data.get("title")||""),subject:String(data.get("subject")||""),repeat:String(data.get("repeat")||"once"),date:String(data.get("date")||today()),endDate:String(data.get("endDate")||""),priority:String(data.get("priority")||"medium"),allDay:data.has("allDay")};
 persistDraft();return true;
}
function today(){const d=new Date();return `${d.getFullYear()}-${pad(d.getMonth()+1)}-${pad(d.getDate())}`;}
timelineMonth=today().slice(0,7);
function shift(k,n){const [y,m,d]=k.split("-").map(Number),v=new Date(y,m-1,d+n);return `${v.getFullYear()}-${pad(v.getMonth()+1)}-${pad(v.getDate())}`;}
function esc(s=""){return String(s).replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));}
function active(t,d){return t.repeat==="daily"?d>=t.startDate&&(!t.endDate||d<=t.endDate):t.date===d;}
function done(t,d){return t.repeat==="daily"?(t.doneDates||[]).includes(d):!!t.done;}
async function save(){await setSetting(KEY,tasks);}
const PLAN_TASKS = [
 {id:"plan-os-jan2-10",title:"محاضرة نظم تشغيل",subject:"نظم التشغيل",repeat:"daily",startDate:"2027-01-02",endDate:"2027-01-10",priority:"high"},
 {id:"plan-analysis2-jan2-10",title:"تقدّم يومي في تحليل 2",subject:"تحليل 2",repeat:"daily",startDate:"2027-01-02",endDate:"2027-01-10",priority:"high"},
 {id:"plan-circuits-jan2-10",title:"دارات منطقية — جلسة يومية للتقدم بالمادة",subject:"دارات منطقية",repeat:"daily",startDate:"2027-01-02",endDate:"2027-01-10",priority:"medium"},
 {id:"plan-os-review-jan11",title:"مراجعة نظم التشغيل والنظر بالعملي",subject:"نظم التشغيل",date:"2027-01-11",priority:"high"},
 {id:"plan-computing-jan12-17",title:"حوسبة — التحضير للامتحان",subject:"حوسبة",repeat:"daily",startDate:"2027-01-12",endDate:"2027-01-17",priority:"high"},
 {id:"plan-analysis2-light-jan12-16",title:"تحليل 2 — جزء يومي خفيف",subject:"تحليل 2",repeat:"daily",startDate:"2027-01-12",endDate:"2027-01-16",priority:"medium"},
 {id:"plan-analysis2-jan18",title:"تحليل 2 — جزء يومي خفيف بعد امتحان الحوسبة",subject:"تحليل 2",date:"2027-01-18",priority:"medium"},
 {id:"plan-analysis2-jan19-20",title:"تحليل 2 — متابعة وإنهاء التحضير",subject:"تحليل 2",repeat:"daily",startDate:"2027-01-19",endDate:"2027-01-20",priority:"high"},
 {id:"plan-algorithms-jan21-24",title:"خوارزميات — التحضير للامتحان",subject:"خوارزميات",repeat:"daily",startDate:"2027-01-21",endDate:"2027-01-24",priority:"high"},
 {id:"plan-or-jan25-30",title:"بحوث عمليات — التحضير للامتحان",subject:"بحوث عمليات",repeat:"daily",startDate:"2027-01-25",endDate:"2027-01-30",priority:"high"},
 {id:"plan-circuits-jan26-27",title:"دارات منطقية — مراجعة",subject:"دارات منطقية",repeat:"daily",startDate:"2027-01-26",endDate:"2027-01-27",priority:"high"},
 {id:"plan-analysis2-jan28-29",title:"تحليل 2 — مراجعة",subject:"تحليل 2",repeat:"daily",startDate:"2027-01-28",endDate:"2027-01-29",priority:"high"},
 {id:"plan-circuits-jan31",title:"دارات منطقية — مراجعة نهائية قبل الامتحان",subject:"دارات منطقية",date:"2027-01-31",priority:"high"},
 {id:"plan-numerical-feb1-6",title:"تحليل عددي — التحضير للامتحان",subject:"تحليل عددي",repeat:"daily",startDate:"2027-02-01",endDate:"2027-02-06",priority:"high"},
 {id:"plan-comms-feb1-5",title:"اتصالات — التحضير للامتحان",subject:"اتصالات",repeat:"daily",startDate:"2027-02-01",endDate:"2027-02-05",priority:"high"},
 {id:"plan-comms-feb7",title:"اتصالات — مراجعة نهائية قبل الامتحان",subject:"اتصالات",date:"2027-02-07",priority:"high"},
];
export async function loadTodoTasks(){
 const stored=await getSetting(KEY);
 const obsoletePlanIds=new Set(["plan-circuits-jan2","plan-circuits-jan5","plan-circuits-jan8","plan-numerical-jan3","plan-numerical-jan6","plan-numerical-jan9","plan-comms-jan4","plan-comms-jan7","plan-comms-jan10","plan-analysis2-jan12-20","plan-or-jan26-30","plan-circuits-jan26-31","plan-numerical-feb2-6","plan-comms-feb2-6","plan-circuits-jan25-31","plan-comms-feb1-6","plan-analysis2-light-jan12-18"]);
 tasks=Array.isArray(stored)?stored.filter(t=>!SAMPLE_IDS.has(t.id)&&!obsoletePlanIds.has(t.id)):[];
 // Reconcile the saved plan with the canonical schedule while preserving completion state.
 let planChanged=!Array.isArray(stored)||tasks.length!==(Array.isArray(stored)?stored.length:0);
 for(const plan of PLAN_TASKS){
  const index=tasks.findIndex(t=>t.id===plan.id);
  if(index===-1){tasks.push({...plan,date:plan.date||plan.startDate,allDay:true,done:false,doneDates:[],createdAt:Date.now()});planChanged=true;}
  else{
   const previous=tasks[index];
   const next={...previous,...plan,date:plan.date||plan.startDate,allDay:true,done:!!previous.done,doneDates:Array.isArray(previous.doneDates)?previous.doneDates:[],createdAt:previous.createdAt||Date.now()};
   if(JSON.stringify(previous)!==JSON.stringify(next))planChanged=true;
   tasks[index]=next;
  }
 }
 if(planChanged)await save();
}
function dateLabel(d){if(d===today())return "اليوم";if(d===shift(today(),1))return "غداً";return new Intl.DateTimeFormat("ar",{weekday:"long",day:"numeric",month:"short"}).format(new Date(d+"T12:00:00"));}
function dayCount(d){return tasks.filter(t=>active(t,d)).length;}
function taskCard(t,d){
 const completed=done(t,d),subject=t.subject||"عام";
 const subjectClass=/نظم التشغيل/.test(subject)?"todo-os":/تحليل/.test(subject)?"todo-analysis":/خوارزميات|برمجة/.test(subject)?"todo-code":"todo-general";
 const priority=t.priority==="high"?"high":t.priority==="low"?"low":"medium";
 return `<article class="todo-task-card ${subjectClass} todo-priority-${priority} ${completed?"is-completed":""}">
 <button class="todo-check" type="button" data-todo-action="toggle" data-id="${esc(t.id)}" data-day="${d}" aria-pressed="${completed}" aria-label="${completed?"إلغاء الإنجاز":"إنجاز المهمة"}"><span>${completed?"✓":""}</span></button>
 <div class="todo-task-content">
  <div class="todo-task-heading"><strong>${esc(t.title)}</strong>${completed?'<span class="todo-done-label">مكتملة</span>':""}</div>
 </div>
 <button class="todo-delete" type="button" data-todo-action="delete" data-id="${esc(t.id)}" aria-label="حذف المهمة" title="حذف المهمة">×</button>
 </article>`;
}
function tasksForDay(day){return tasks.filter(t=>active(t,day)).sort((a,b)=>({high:0,medium:1,low:2}[a.priority]??1)-({high:0,medium:1,low:2}[b.priority]??1));}
function timelineGroups(examMap=new Map()){
 let start="",end="";
 if(timelineView==="all"){
  const starts=tasks.map(t=>t.repeat==="daily"?t.startDate:t.date).filter(Boolean);
  const ends=tasks.map(t=>t.repeat==="daily"?(t.endDate||t.startDate):t.date).filter(Boolean);
  const examDates=[...examMap.keys()];
  const allStarts=[...starts,...examDates],allEnds=[...ends,...examDates];
  if(!allStarts.length)return [];
  start=[...allStarts].sort()[0];end=[...allEnds].sort().at(-1)||start;
 }else{
  const first=timelineMonth.split("-").map(Number),last=(timelineView==="two"?monthShift(timelineMonth,1):timelineMonth).split("-").map(Number);
  start=first[0]+"-"+pad(first[1])+"-01";end=last[0]+"-"+pad(last[1])+"-"+pad(new Date(last[0],last[1],0).getDate());
 }
 const out=[];
 for(let day=start;day<=end;day=shift(day,1)){
  const items=tasksForDay(day),exams=examMap.get(day)||[];
  if(items.length||exams.length)out.push({day,items,exams,title:dateLabel(day)});
 }
 return out;
}
function monthLabel(key){const [y,m]=key.split("-").map(Number);return new Intl.DateTimeFormat("ar",{month:"long",year:"numeric"}).format(new Date(y,m-1,1));}
function monthShift(key,amount){const [y,m]=key.split("-").map(Number),d=new Date(y,m-1+amount,1);return `${d.getFullYear()}-${pad(d.getMonth()+1)}`;}
function calendarMarkup(){
 const [y,m]=datePickerMonth.split("-").map(Number),first=new Date(y,m-1,1),offset=first.getDay(),days=new Date(y,m,0).getDate();
 const cells=Array.from({length:offset},()=>'<span class="todo-calendar-empty"></span>');
 for(let n=1;n<=days;n++){const key=`${y}-${pad(m)}-${pad(n)}`;cells.push(`<button type="button" class="todo-calendar-day ${key===today()?"is-today":""}" data-date-choice="${key}">${n}</button>`);}
 return `<div class="todo-date-backdrop"><section class="todo-date-dialog" role="dialog" aria-modal="true" aria-label="اختيار التاريخ"><header class="todo-date-dialog-head"><div><span>التاريخ</span><h3>اختر يوم التنفيذ</h3></div><button type="button" data-date-close aria-label="إغلاق">×</button></header><div class="todo-calendar-nav"><button type="button" data-date-month="-1" aria-label="الشهر السابق">‹</button><strong>${monthLabel(datePickerMonth)}</strong><button type="button" data-date-month="1" aria-label="الشهر التالي">›</button></div><div class="todo-calendar-weekdays"><span>أحد</span><span>اثن</span><span>ثلا</span><span>أرب</span><span>خمي</span><span>جمع</span><span>سبت</span></div><div class="todo-calendar-grid">${cells.join("")}</div><footer><button type="button" data-date-today>اليوم</button><button type="button" data-date-close>إلغاء</button></footer></section></div>`;
}
function weekStrip(examDays=new Set()){
 const base=today();
 return Array.from({length:7},(_,i)=>{const d=shift(base,i),date=new Date(d+"T12:00:00"),weekday=new Intl.DateTimeFormat("ar",{weekday:"short"}).format(date),num=new Intl.DateTimeFormat("ar",{day:"numeric"}).format(date),count=dayCount(d),activeDay=(selectedDay||base)===d,isExam=examDays.has(d);
 return `<button type="button" class="todo-day-chip ${activeDay?"is-selected":""} ${d===base?"is-today":""} ${isExam?"has-exam":""}" data-todo-day="${d}"><span>${weekday}</span><strong>${num}</strong>${isExam?'<em class="todo-day-exam-mark" title="يوجد امتحان بهذا اليوم">امتحان</em>':""}<i class="${count?"has-tasks":""}">${count?count+" مهام":"—"}</i></button>`;}).join("");
}
function examPreviewMarkup(subjects,appointments){
 const todayKey=today();
 const subjectById=new Map(subjects.map(s=>[s.id,s]));
 const exams=appointments
  .filter(a=>(a.kind==="theoryExam"||a.kind==="practicalExam"||a.id?.endsWith(":theoretical-exam")||a.id?.endsWith(":practical-exam"))&&a.date>=todayKey&&!a.examOutcome&&subjectById.has(a.subjectId))
  .sort((a,b)=>a.date.localeCompare(b.date)||(a.time||"").localeCompare(b.time||""));
 if(!exams.length)return `<section class="todo-exam-panel"><div class="todo-exam-panel-head"><div><span class="todo-section-eyebrow">موعدك الأكاديمي</span><h2>الامتحانات القادمة</h2></div><a href="#schedules">إدارة المواعيد <span aria-hidden="true">←</span></a></div><p class="todo-exam-empty">ما عندك امتحانات قادمة مسجّلة حالياً.</p></section>`;
 const cards=exams.map(a=>{
  const subject=subjectById.get(a.subjectId);
  const delta=Math.round((Date.parse(a.date+"T00:00:00Z")-Date.parse(todayKey+"T00:00:00Z"))/86400000);
  const dateText=new Intl.DateTimeFormat("ar",{weekday:"long",day:"numeric",month:"long"}).format(new Date(a.date+"T12:00:00"));
  const countdown=delta===0?"اليوم":delta===1?"باقي يوم واحد":`باقي ${delta} أيام`;
  const kind=a.kind==="practicalExam"||a.id?.endsWith(":practical-exam")?"امتحان عملي":"امتحان نظري";
  return `<article class="todo-exam-card ${delta<=3?"is-near":""}">
   <div class="todo-exam-card-top"><strong class="todo-exam-subject">${esc(subject.name)}</strong><b class="todo-exam-countdown">${countdown}</b></div>
   <div class="todo-exam-card-bottom"><strong class="todo-exam-date">${dateText}</strong><span class="todo-exam-kind">${kind}</span></div>
  </article>`;
 }).join("");
 return `<section class="todo-exam-panel"><div class="todo-exam-panel-head"><div><span class="todo-section-eyebrow">خلي مواعيدك قدامك</span><h2>الامتحانات القادمة <small class="todo-exam-total">${exams.length}</small></h2></div><a href="#schedules">كل المواعيد <span aria-hidden="true">←</span></a></div><div class="todo-exam-list">${cards}</div></section>`;
}
let todoTimelineObserverInstalled=false;
function installTodoTimelineObserver(){
 if(todoTimelineObserverInstalled||typeof MutationObserver==="undefined"||!document.documentElement)return;
 todoTimelineObserverInstalled=true;
 let frame=0;
 const update=()=>{
  frame=0;
  document.querySelectorAll(".todo-day-group").forEach(group=>{
   const dot=group.querySelector(".todo-group-date-dot");
   const spine=group.querySelector(".todo-day-spine");
   const cards=group.querySelectorAll(".todo-task-card");
   if(!dot||!spine||!cards.length){if(spine)spine.style.height="0px";return;}
   const groupRect=group.getBoundingClientRect();
   const dotRect=dot.getBoundingClientRect();
   const lastRect=cards[cards.length-1].getBoundingClientRect();
   const start=dotRect.top+dotRect.height/2-groupRect.top;
   const end=lastRect.top+lastRect.height/2-groupRect.top;
   spine.style.top=Math.max(0,start)+"px";
   spine.style.height=Math.max(0,end-start)+"px";
  });
 };
 const schedule=()=>{if(!frame)frame=requestAnimationFrame(update);};
 new MutationObserver(schedule).observe(document.documentElement,{childList:true,subtree:true});
 window.addEventListener("resize",schedule,{passive:true});
 schedule();
}
export function renderTodoPage(subjects=[],appointments=[]){
 installTodoTimelineObserver();
 const d=today(),todays=tasksForDay(d),finished=todays.filter(t=>done(t,d)).length,total=todays.length,pct=total?Math.round(finished/total*100):0;
 const examAppointments=appointments.filter(a=>(a.kind==="theoryExam"||a.kind==="practicalExam"||a.id?.endsWith(":theoretical-exam")||a.id?.endsWith(":practical-exam"))&&a.date&&!a.examOutcome);
 const subjectById=new Map(subjects.map(s=>[s.id,s]));
 const examMap=new Map();
 for(const a of examAppointments){
  const subject=subjectById.get(a.subjectId),kind=a.kind==="practicalExam"||a.id?.endsWith(":practical-exam")?"عملي":"نظري";
  const entry={subject:subject?.name||"امتحان",kind};
  if(!examMap.has(a.date))examMap.set(a.date,[]);
  examMap.get(a.date).push(entry);
 }
 // Exam dates stay clear of automatically generated plan tasks; manually added tasks remain visible.
 const examOnlyItems=(items,exams)=>exams?.length?items.filter(task=>!String(task.id||"").startsWith("plan-")):items;
 const addNextDayExamPrep=g=>{
  const exams=g.exams||examMap.get(g.day)||[];
  if(!exams.length)return {...g,examPrep:null};
  const nextDay=shift(g.day,1),nextExams=examMap.get(nextDay)||[];
  const nextExam=nextExams[0];
  const nextSubject=nextExam?.subject;
  return {...g,examPrep:nextSubject?{subject:nextSubject,title:`دراسة ${nextSubject} استعداداً لامتحان الغد`}:null};
 };
 const weekDay=selectedDay||d,weekExams=examMap.get(weekDay)||[],weekItems=examOnlyItems(tasksForDay(weekDay),weekExams);
 const rawGroups=timelineView==="week"?[{day:weekDay,items:weekItems,exams:weekExams,title:weekDay===d?"مهام اليوم":dateLabel(weekDay)}]:timelineGroups(examMap);
 const groups=rawGroups.map(g=>addNextDayExamPrep({...g,items:examOnlyItems(g.items,g.exams||examMap.get(g.day)||[]),exams:g.exams||examMap.get(g.day)||[]}));
 const list=groups.flatMap(g=>g.items);
 const options=[...new Set(subjects.map(s=>s.name).filter(Boolean))];
 if(!options.length)options.push("نظم التشغيل","التحليل 2","عام");
 if(!draft.subject||(!options.includes(draft.subject)&&draft.subject!=="عام"))draft.subject=options[0]||"عام";
 const examDays=new Set(examMap.keys());
 const rendered=groups.map(g=>`<section class="todo-day-group ${g.exams?.length?"todo-day-is-exam":""}"><span class="todo-day-spine" aria-hidden="true"></span><header class="todo-group-heading ${g.exams?.length?"todo-exam-day-heading":""}"><div class="todo-group-date-line"><span class="todo-group-date-dot"></span><h3>${g.title}</h3>${g.exams?.length?'<span class="todo-exam-day-badge" title="هذا اليوم يوم امتحان">امتحان</span>':""}</div><span>${g.items.length} مهام</span></header>${g.items.length?g.items.map(t=>taskCard(t,g.day)).join(""):g.examPrep?`<article class="todo-task-card todo-general todo-priority-high"><span class="todo-check todo-exam-prep-check" aria-hidden="true">•</span><div class="todo-task-content"><div class="todo-task-heading"><strong>${esc(g.examPrep.title)}</strong></div></div></article>`:g.exams?.length?"":'<div class="todo-empty-state"><span class="todo-empty-illustration">✓</span><strong>يومك لسه فاضي!</strong><p>ما في مهام مجدولة هون. استغل المساحة أو أضف مهمة جديدة.</p></div>'}</section>`).join("");
 return `<section class="page-view todo-page">
 <header class="todo-hero"><div class="todo-hero-copy"><span class="todo-hero-kicker"><i></i> مساحة التخطيط الشخصي</span><h1>خلّي يومك <em>يمشي بخطة.</em></h1><p>كل اللي عليك اليوم، مرتب حسب الأولوية — خطوة ورا خطوة.</p><div class="todo-hero-date"><span>▦</span>${new Intl.DateTimeFormat("ar",{weekday:"long",day:"numeric",month:"long"}).format(new Date(d+"T12:00:00"))}</div></div><div class="todo-hero-art" aria-hidden="true"><div class="todo-hero-orbit"></div><div class="todo-hero-check">✓</div><span class="todo-spark todo-spark-one">✦</span><span class="todo-spark todo-spark-two">✧</span></div></header>

 ${examPreviewMarkup(subjects,appointments)}

 <section class="todo-compose-panel"><div class="todo-compose-heading"><div><span class="todo-compose-icon">＋</span><div><span class="todo-section-eyebrow">لا تتركها في بالك</span><h2>أضف مهمة جديدة</h2></div></div><span class="todo-compose-note">خطط بذكاء، وخلّي التنفيذ علينا نرتبه.</span></div>
 <form class="todo-form" data-todo-form><label class="todo-task-input"><span>شو بدك تنجز؟</span><input name="title" required maxlength="120" value="${esc(draft.title)}" placeholder="مثلاً: مراجعة محاضرة المقاطعات..."></label>
 <div class="todo-form-grid"><label><span>المادة</span><select name="subject">${options.map(x=>`<option value="${esc(x)}" ${draft.subject===x?"selected":""}>${esc(x)}</option>`).join("")}<option value="عام" ${draft.subject==="عام"?"selected":""}>عام / شخصي</option></select></label>
 <label><span>نوع المهمة</span><select name="repeat"><option value="once" ${draft.repeat==="once"?"selected":""}>مرة واحدة</option><option value="daily" ${draft.repeat==="daily"?"selected":""}>تتكرر كل يوم</option></select></label>
 <label class="todo-date-field"><span>تاريخ التنفيذ</span><input name="date" type="hidden" value="${esc(draft.date)}" required><button type="button" data-date-open="date" class="todo-date-trigger"><span>▦</span><b>${dateLabel(draft.date)}</b><i>اختيار التاريخ</i></button></label>
 <label class="todo-date-field"><span>تكرار حتى</span><input name="endDate" type="hidden" value="${esc(draft.endDate)}"><button type="button" data-date-open="endDate" class="todo-date-trigger"><span>▦</span><b>${dateLabel(draft.endDate)}</b><i>اختيار تاريخ النهاية</i></button></label>
 <label><span>الأولوية</span><select name="priority"><option value="high" ${draft.priority==="high"?"selected":""}>🔴 عالية</option><option value="medium" ${draft.priority==="medium"?"selected":""}>🟠 متوسطة</option><option value="low" ${draft.priority==="low"?"selected":""}>⚪ منخفضة</option></select></label>
 </div><div class="todo-form-footer"><label class="todo-all-day"><input name="allDay" type="checkbox" ${draft.allDay?"checked":""}><span><b>مهمة خلال اليوم</b><small>بدون وقت محدد</small></span></label><button class="todo-add-button" type="submit"><span>＋</span> إضافة إلى خطتي</button></div></form></section>
 <section class="todo-tasks-section"><div class="todo-tasks-heading"><div><span class="todo-section-eyebrow">مساحة التنفيذ</span><h2>مهامك <span class="todo-task-count">${list.length}</span></h2></div><div class="todo-view-tabs todo-range-tabs" role="tablist" aria-label="الفترة الزمنية"><button type="button" data-timeline-view="week" class="${timelineView==="week"?"is-active":""}">أسبوع</button><button type="button" data-timeline-view="month" class="${timelineView==="month"?"is-active":""}">شهر</button><button type="button" data-timeline-view="two" class="${timelineView==="two"?"is-active":""}">شهرين</button><button type="button" data-timeline-view="all" class="${timelineView==="all"?"is-active":""}">الكل</button></div></div><div class="todo-timeline-nav" ${timelineView==="week"||timelineView==="all"?"hidden":""}><button type="button" data-timeline-month="-1">‹</button><strong>${timelineView==="month"?monthLabel(timelineMonth):monthLabel(timelineMonth)+" – "+monthLabel(monthShift(timelineMonth,1))}</strong><button type="button" data-timeline-month="1">›</button></div><div class="todo-week-filter" ${timelineView!=="week"?"hidden":""}><div class="todo-inline-days" aria-label="اختيار يوم المهام">${weekStrip(examDays)}</div></div><div class="todo-task-groups">${rendered||'<div class="todo-empty-state"><strong>ما في مهام ضمن هالفترة</strong></div>'}</div></section>
 </section>${datePickerField?calendarMarkup():""}`;
}
export async function handleTodoAction(target){
 const close=target.closest("[data-date-close]");
 if(close||target.matches(".todo-date-backdrop")){datePickerField="";return true;}
 const open=target.closest("[data-date-open]");
 if(open){datePickerField=open.dataset.dateOpen;const value=document.querySelector(`[data-todo-form] [name="${datePickerField}"]`)?.value||today();datePickerMonth=value.slice(0,7);return true;}
 const month=target.closest("[data-date-month]");
 if(month){datePickerMonth=monthShift(datePickerMonth,Number(month.dataset.dateMonth));return true;}
 const choice=target.closest("[data-date-choice]");
 if(choice){const form=document.querySelector("[data-todo-form]"),input=form?.elements[datePickerField],button=form?.querySelector(`[data-date-open="${datePickerField}"]`);if(input)input.value=choice.dataset.dateChoice;draft[datePickerField]=choice.dataset.dateChoice;persistDraft();if(button)button.querySelector("b").textContent=dateLabel(choice.dataset.dateChoice);datePickerField="";return true;}
 const todayButton=target.closest("[data-date-today]");
 if(todayButton){const form=document.querySelector("[data-todo-form]"),input=form?.elements[datePickerField],button=form?.querySelector(`[data-date-open="${datePickerField}"]`);if(input)input.value=today();draft[datePickerField]=today();persistDraft();if(button)button.querySelector("b").textContent="اليوم";datePickerField="";return true;}
 const timeline=target.closest("[data-timeline-view]");if(timeline){timelineView=timeline.dataset.timelineView;if(timelineView==="week")selectedDay=today();return true;}
 const timelineNav=target.closest("[data-timeline-month]");if(timelineNav){timelineMonth=monthShift(timelineMonth,Number(timelineNav.dataset.timelineMonth)*(timelineView==="two"?2:1));return true;}
 const day=target.closest("[data-todo-day]");if(day){selectedDay=day.dataset.todoDay;timelineView="week";return true;}
 const b=target.closest("[data-todo-action]");if(!b)return false;
 const t=tasks.find(x=>x.id===b.dataset.id);if(!t)return true;
 if(b.dataset.todoAction==="delete")tasks=tasks.filter(x=>x.id!==t.id);
 else{const d=b.dataset.day||today();if(t.repeat==="daily"){const dates=new Set(t.doneDates||[]);dates.has(d)?dates.delete(d):dates.add(d);t.doneDates=[...dates];}else t.done=!t.done;}
 await save();return true;
}
export async function handleTodoSubmit(form){
 if(!form.matches("[data-todo-form]"))return false;
 const data=new FormData(form),title=String(data.get("title")||"").trim(),date=String(data.get("date")||""),repeat=data.get("repeat")==="daily"?"daily":"once",end=String(data.get("endDate")||"");
 if(!title||!date)throw new Error("اكتب اسم المهمة وحدد تاريخها.");
 if(repeat==="daily"&&end&&end<date)throw new Error("تاريخ النهاية يجب أن يكون بعد تاريخ البداية.");
 tasks.unshift({id:globalThis.crypto?.randomUUID?.()||"task-"+Date.now(),title,subject:String(data.get("subject")||"عام"),repeat,date,startDate:date,endDate:repeat==="daily"?end:"",allDay:data.has("allDay"),priority:String(data.get("priority")||"medium"),done:false,doneDates:[],createdAt:Date.now()});
 await save();datePickerField="";draft=defaultDraft();try{sessionStorage.removeItem(DRAFT_KEY);}catch{}form.reset();return true;
}