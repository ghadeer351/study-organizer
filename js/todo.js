import { getSetting, setSetting } from "./storage.js";
const KEY="studyFlowTodoTasksV1";
const SAMPLE_IDS=new Set(["os-daily-plan","analysis-daily-plan","todo-os-daily-2027","todo-analysis-daily-2027"]);
let tasks=[],filter="today",selectedDay="",datePickerField="",datePickerMonth="";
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
function shift(k,n){const [y,m,d]=k.split("-").map(Number),v=new Date(y,m-1,d+n);return `${v.getFullYear()}-${pad(v.getMonth()+1)}-${pad(v.getDate())}`;}
function esc(s=""){return String(s).replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));}
function active(t,d){return t.repeat==="daily"?d>=t.startDate&&(!t.endDate||d<=t.endDate):t.date===d;}
function done(t,d){return t.repeat==="daily"?(t.doneDates||[]).includes(d):!!t.done;}
async function save(){await setSetting(KEY,tasks);}
export async function loadTodoTasks(){
 const stored=await getSetting(KEY);
 tasks=Array.isArray(stored)?stored.filter(t=>!SAMPLE_IDS.has(t.id)):[];
 if(Array.isArray(stored)&&tasks.length!==stored.length)await save();
}
function dateLabel(d){if(d===today())return "اليوم";if(d===shift(today(),1))return "غداً";return new Intl.DateTimeFormat("ar",{weekday:"long",day:"numeric",month:"short"}).format(new Date(d+"T12:00:00"));}
function dayCount(d){return tasks.filter(t=>active(t,d)).length;}
function taskCard(t,d){
 const completed=done(t,d),subject=t.subject||"عام";
 const subjectClass=/نظم التشغيل/.test(subject)?"todo-os":/تحليل/.test(subject)?"todo-analysis":/خوارزميات|برمجة/.test(subject)?"todo-code":"todo-general";
 const priority=t.priority==="high"?"high":t.priority==="low"?"low":"medium";
 const repeat=t.repeat==="daily";
 const priorityLabel=priority==="high"?"أولوية عالية":priority==="low"?"أولوية منخفضة":"أولوية متوسطة";
 return `<article class="todo-task-card ${subjectClass} todo-priority-${priority} ${completed?"is-completed":""}">
 <button class="todo-check" type="button" data-todo-action="toggle" data-id="${esc(t.id)}" data-day="${d}" aria-pressed="${completed}" aria-label="${completed?"إلغاء الإنجاز":"إنجاز المهمة"}"><span>${completed?"✓":""}</span></button>
 <div class="todo-task-content">
  <div class="todo-task-heading"><strong>${esc(t.title)}</strong>${completed?'<span class="todo-done-label">مكتملة</span>':""}</div>
  <div class="todo-task-meta">
   <span class="todo-subject-pill"><i aria-hidden="true"></i>${esc(subject)}</span>
   <span class="todo-priority-pill"><i aria-hidden="true"></i>${priorityLabel}</span>
   ${repeat?'<span class="todo-repeat-pill">↻ تتكرر يومياً</span>':'<span class="todo-once-pill">مهمة لمرة واحدة</span>'}
   ${t.allDay?'<span class="todo-time-pill">◷ طوال اليوم</span>':""}
  </div>
 </div>
 <button class="todo-delete" type="button" data-todo-action="delete" data-id="${esc(t.id)}" aria-label="حذف المهمة" title="حذف المهمة">×</button>
 </article>`;
}
function tasksForDay(day){return tasks.filter(t=>active(t,day)).sort((a,b)=>({high:0,medium:1,low:2}[a.priority]??1)-({high:0,medium:1,low:2}[b.priority]??1));}
function filteredTasks(){
 const d=today();
 if(filter==="today")return tasksForDay(d);
 if(filter==="day")return tasksForDay(selectedDay||d);
 if(filter==="recurring")return tasks.filter(t=>t.repeat==="daily");
 if(filter==="upcoming")return tasks.filter(t=>t.repeat!=="daily"&&t.date>=d).sort((a,b)=>a.date.localeCompare(b.date));
 return [...tasks].sort((a,b)=>(a.repeat==="daily"?a.startDate:a.date).localeCompare(b.repeat==="daily"?b.startDate:b.date));
}
function dateGroup(list){
 if(filter!=="upcoming")return [{day:filter==="day"?(selectedDay||today()):today(),items:list,title:filter==="today"?"مهام اليوم":filter==="day"?dateLabel(selectedDay||today()):filter==="recurring"?"روتينك اليومي":"كل المهام"}];
 return [...new Set(list.map(t=>t.date))].map(day=>({day,items:list.filter(t=>t.date===day),title:dateLabel(day)}));
}
function monthLabel(key){const [y,m]=key.split("-").map(Number);return new Intl.DateTimeFormat("ar",{month:"long",year:"numeric"}).format(new Date(y,m-1,1));}
function monthShift(key,amount){const [y,m]=key.split("-").map(Number),d=new Date(y,m-1+amount,1);return `${d.getFullYear()}-${pad(d.getMonth()+1)}`;}
function calendarMarkup(){
 const [y,m]=datePickerMonth.split("-").map(Number),first=new Date(y,m-1,1),offset=first.getDay(),days=new Date(y,m,0).getDate();
 const cells=Array.from({length:offset},()=>'<span class="todo-calendar-empty"></span>');
 for(let n=1;n<=days;n++){const key=`${y}-${pad(m)}-${pad(n)}`;cells.push(`<button type="button" class="todo-calendar-day ${key===today()?"is-today":""}" data-date-choice="${key}">${n}</button>`);}
 return `<div class="todo-date-backdrop"><section class="todo-date-dialog" role="dialog" aria-modal="true" aria-label="اختيار التاريخ"><header class="todo-date-dialog-head"><div><span>التاريخ</span><h3>اختر يوم التنفيذ</h3></div><button type="button" data-date-close aria-label="إغلاق">×</button></header><div class="todo-calendar-nav"><button type="button" data-date-month="-1" aria-label="الشهر السابق">‹</button><strong>${monthLabel(datePickerMonth)}</strong><button type="button" data-date-month="1" aria-label="الشهر التالي">›</button></div><div class="todo-calendar-weekdays"><span>أحد</span><span>اثن</span><span>ثلا</span><span>أرب</span><span>خمي</span><span>جمع</span><span>سبت</span></div><div class="todo-calendar-grid">${cells.join("")}</div><footer><button type="button" data-date-today>اليوم</button><button type="button" data-date-close>إلغاء</button></footer></section></div>`;
}
function weekStrip(){
 const base=today();
 return Array.from({length:7},(_,i)=>{const d=shift(base,i),date=new Date(d+"T12:00:00"),weekday=new Intl.DateTimeFormat("ar",{weekday:"short"}).format(date),num=new Intl.DateTimeFormat("ar",{day:"numeric"}).format(date),count=dayCount(d),activeDay=(filter==="day"?selectedDay:base)===d;
 return `<button type="button" class="todo-day-chip ${activeDay?"is-selected":""} ${d===base?"is-today":""}" data-todo-day="${d}"><span>${weekday}</span><strong>${num}</strong><i class="${count?"has-tasks":""}">${count?count+" مهام":"—"}</i></button>`;}).join("");
}
function examPreviewMarkup(subjects,appointments){
 const todayKey=today();
 const subjectById=new Map(subjects.map(s=>[s.id,s]));
 const exams=appointments.filter(a=>(a.kind==="theoryExam"||a.kind==="practicalExam"||a.id?.endsWith(":theoretical-exam")||a.id?.endsWith(":practical-exam"))&&a.date>=todayKey&&!a.examOutcome&&subjectById.has(a.subjectId))
  .sort((a,b)=>a.date.localeCompare(b.date)||(a.time||"").localeCompare(b.time||"")).slice(0,4);
 if(!exams.length)return `<section class="todo-exam-panel"><div class="todo-exam-panel-head"><div><span class="todo-section-eyebrow">موعدك الأكاديمي</span><h2>الامتحانات القادمة</h2></div><a href="#schedule">إدارة المواعيد <span aria-hidden="true">←</span></a></div><p class="todo-exam-empty">ما عندك امتحانات قادمة مسجّلة حالياً.</p></section>`;
 const cards=exams.map(a=>{
  const subject=subjectById.get(a.subjectId),delta=Math.round((Date.parse(a.date+"T00:00:00Z")-Date.parse(todayKey+"T00:00:00Z"))/86400000);
  const dateText=new Intl.DateTimeFormat("ar",{weekday:"short",day:"numeric",month:"short"}).format(new Date(a.date+"T12:00:00"));
  const countdown=delta===0?"اليوم":delta===1?"بكرا":`بعد ${delta} يوم`;
  const kind=a.kind==="practicalExam"||a.id?.endsWith(":practical-exam")?"عملي":"نظري";
  return `<article class="todo-exam-card ${delta<=3?"is-near":""}"><span class="todo-exam-date-icon" aria-hidden="true">▦</span><div class="todo-exam-info"><strong>${esc(subject.name)}</strong><span>${kind} · ${dateText}</span></div><b class="todo-exam-countdown">${countdown}</b></article>`;
 }).join("");
 return `<section class="todo-exam-panel"><div class="todo-exam-panel-head"><div><span class="todo-section-eyebrow">خلي مواعيدك قدامك</span><h2>الامتحانات القادمة</h2></div><a href="#schedule">كل المواعيد <span aria-hidden="true">←</span></a></div><div class="todo-exam-list">${cards}</div></section>`;
}
export function renderTodoPage(subjects=[],appointments=[]){
 const d=today(),todays=tasksForDay(d),finished=todays.filter(t=>done(t,d)).length,total=todays.length,pct=total?Math.round(finished/total*100):0;
 const list=filteredTasks(),groups=dateGroup(list),recurringCount=tasks.filter(t=>t.repeat==="daily").length,upcomingCount=tasks.filter(t=>t.repeat!=="daily"&&t.date>=d).length;
 const options=[...new Set(subjects.map(s=>s.name).filter(Boolean))];
 if(!options.length)options.push("نظم التشغيل","التحليل 2","عام");
 if(!draft.subject||(!options.includes(draft.subject)&&draft.subject!=="عام"))draft.subject=options[0]||"عام";
 const rendered=groups.map(g=>`<section class="todo-day-group"><header class="todo-group-heading"><div><span class="todo-group-date-dot"></span><h3>${g.title}</h3></div><span>${g.items.length} مهام</span></header>${g.items.length?g.items.map(t=>taskCard(t,g.day)).join(""):'<div class="todo-empty-state"><span class="todo-empty-illustration">✓</span><strong>يومك لسه فاضي!</strong><p>ما في مهام مجدولة هون. استغل المساحة أو أضف مهمة جديدة.</p></div>'}</section>`).join("");
 const activeTab=filter==="day"?"today":filter;
 return `<section class="page-view todo-page">
 <header class="todo-hero"><div class="todo-hero-copy"><span class="todo-hero-kicker"><i></i> مساحة التخطيط الشخصي</span><h1>خلّي يومك <em>يمشي بخطة.</em></h1><p>كل اللي عليك اليوم، مرتب حسب الأولوية — خطوة ورا خطوة.</p><div class="todo-hero-date"><span>▦</span>${new Intl.DateTimeFormat("ar",{weekday:"long",day:"numeric",month:"long"}).format(new Date(d+"T12:00:00"))}</div></div><div class="todo-hero-art" aria-hidden="true"><div class="todo-hero-orbit"></div><div class="todo-hero-check">✓</div><span class="todo-spark todo-spark-one">✦</span><span class="todo-spark todo-spark-two">✧</span></div></header>
 <section class="todo-overview">
 <article class="todo-progress-feature"><div class="todo-progress-text"><span class="todo-card-overline">حصيلة اليوم</span><strong>${finished}<small> / ${total}</small></strong><p>${pct===100&&total?"أنجزت كل مهامك، تستاهل استراحة!":"مهام مكتملة من إجمالي مهام اليوم"}</p></div><div class="todo-progress-ring" style="--todo-progress:${pct}"><div><b>${pct}<small>٪</small></b><span>الإنجاز</span></div></div><div class="todo-progress-bottom"><span>تقدمك اليوم</span><b>${pct}٪</b><div><i style="width:${pct}%"></i></div></div></article>
 <article class="todo-stat-card todo-stat-blue"><span class="todo-stat-icon">↻</span><span class="todo-stat-label">روتين يومي</span><strong>${recurringCount}</strong><small>مهمة متكررة</small><span class="todo-stat-decoration">↻</span></article>
 <article class="todo-stat-card todo-stat-violet"><span class="todo-stat-icon">◷</span><span class="todo-stat-label">على الطريق</span><strong>${upcomingCount}</strong><small>مهمة قادمة</small><span class="todo-stat-decoration">✦</span></article>
 </section>
 ${examPreviewMarkup(subjects,appointments)}
  <section class="todo-week-panel"><div class="todo-section-title"><div><span class="todo-section-eyebrow">نظرة سريعة</span><h2>أسبوعك الحالي</h2></div><span class="todo-week-hint">اختر يوماً لعرض مهامه</span></div><div class="todo-week-strip">${weekStrip()}</div></section>
 <section class="todo-compose-panel"><div class="todo-compose-heading"><div><span class="todo-compose-icon">＋</span><div><span class="todo-section-eyebrow">لا تتركها في بالك</span><h2>أضف مهمة جديدة</h2></div></div><span class="todo-compose-note">خطط بذكاء، وخلّي التنفيذ علينا نرتبه.</span></div>
 <form class="todo-form" data-todo-form><label class="todo-task-input"><span>شو بدك تنجز؟</span><input name="title" required maxlength="120" value="${esc(draft.title)}" placeholder="مثلاً: مراجعة محاضرة المقاطعات..."></label>
 <div class="todo-form-grid"><label><span>المادة</span><select name="subject">${options.map(x=>`<option value="${esc(x)}" ${draft.subject===x?"selected":""}>${esc(x)}</option>`).join("")}<option value="عام" ${draft.subject==="عام"?"selected":""}>عام / شخصي</option></select></label>
 <label><span>نوع المهمة</span><select name="repeat"><option value="once" ${draft.repeat==="once"?"selected":""}>مرة واحدة</option><option value="daily" ${draft.repeat==="daily"?"selected":""}>تتكرر كل يوم</option></select></label>
 <label class="todo-date-field"><span>تاريخ التنفيذ</span><input name="date" type="hidden" value="${esc(draft.date)}" required><button type="button" data-date-open="date" class="todo-date-trigger"><span>▦</span><b>${dateLabel(draft.date)}</b><i>اختيار التاريخ</i></button></label>
 <label class="todo-date-field"><span>تكرار حتى</span><input name="endDate" type="hidden" value="${esc(draft.endDate)}"><button type="button" data-date-open="endDate" class="todo-date-trigger"><span>▦</span><b>${dateLabel(draft.endDate)}</b><i>اختيار تاريخ النهاية</i></button></label>
 <label><span>الأولوية</span><select name="priority"><option value="high" ${draft.priority==="high"?"selected":""}>🔴 عالية</option><option value="medium" ${draft.priority==="medium"?"selected":""}>🟠 متوسطة</option><option value="low" ${draft.priority==="low"?"selected":""}>⚪ منخفضة</option></select></label>
 </div><div class="todo-form-footer"><label class="todo-all-day"><input name="allDay" type="checkbox" ${draft.allDay?"checked":""}><span><b>مهمة خلال اليوم</b><small>بدون وقت محدد</small></span></label><button class="todo-add-button" type="submit"><span>＋</span> إضافة إلى خطتي</button></div></form></section>
 <section class="todo-tasks-section"><div class="todo-tasks-heading"><div><span class="todo-section-eyebrow">مساحة التنفيذ</span><h2>مهامك <span class="todo-task-count">${list.length}</span></h2></div><div class="todo-view-tabs" role="tablist" aria-label="عرض المهام"><button type="button" data-todo-filter="today" class="${activeTab==="today"?"is-active":""}">اليوم <i>${total}</i></button><button type="button" data-todo-filter="upcoming" class="${activeTab==="upcoming"?"is-active":""}">القادمة</button><button type="button" data-todo-filter="recurring" class="${activeTab==="recurring"?"is-active":""}">التكرارية <i>${recurringCount}</i></button><button type="button" data-todo-filter="all" class="${activeTab==="all"?"is-active":""}">الكل</button></div></div><div class="todo-task-groups">${rendered}</div></section>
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
 const day=target.closest("[data-todo-day]");if(day){selectedDay=day.dataset.todoDay;filter="day";return true;}
 const f=target.closest("[data-todo-filter]");if(f){filter=f.dataset.todoFilter;return true;}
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