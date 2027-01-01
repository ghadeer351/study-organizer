import { getSetting, setSetting } from "./storage.js";
const KEY="studyFlowTodoTasksV1"; let tasks=[]; let filter="today";
const pad=n=>String(n).padStart(2,"0");
function today(){const d=new Date();return `${d.getFullYear()}-${pad(d.getMonth()+1)}-${pad(d.getDate())}`;}
function shift(k,n){const [y,m,d]=k.split("-").map(Number),v=new Date(y,m-1,d+n);return `${v.getFullYear()}-${pad(v.getMonth()+1)}-${pad(v.getDate())}`; }
function esc(s=""){return String(s).replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));}
const active=(t,d)=>t.repeat==="daily"?d>=t.startDate&&(!t.endDate||d<=t.endDate):t.date===d;
const done=(t,d)=>t.repeat==="daily"?(t.doneDates||[]).includes(d):!!t.done;
async function save(){await setSetting(KEY,tasks);}
export async function loadTodoTasks(){
 const old=await getSetting(KEY); if(Array.isArray(old)){tasks=old;return;}
 const d=today();
 tasks=[
 {id:"os-daily-plan",title:"إنجاز محاضرة واحدة من نظم التشغيل",subject:"نظم التشغيل",repeat:"daily",startDate:d,endDate:"2027-01-11",allDay:true,priority:"high",doneDates:[]},
 {id:"analysis-daily-plan",title:"جلسة دراسة للتحليل 2 — 90 دقيقة",subject:"التحليل 2",repeat:"daily",startDate:d,endDate:"2027-01-20",allDay:true,priority:"medium",doneDates:[]}
 ]; await save();
}
function dateLabel(d){if(d===today())return "اليوم";if(d===shift(today(),1))return "غداً";return new Intl.DateTimeFormat("ar",{weekday:"long",day:"numeric",month:"short"}).format(new Date(d+"T12:00:00"));}
function card(t,d,showDate=false){
 const isDone=done(t,d),repeat=t.repeat==="daily";
 const subject=t.subject==="نظم التشغيل"?"todo-os":t.subject==="التحليل 2"?"todo-analysis":"todo-general";
 const priority=t.priority==="high"?"todo-high":t.priority==="low"?"todo-low":"todo-medium";
 return `<article class="todo-task ${isDone?"is-done":""}"><button class="todo-check" type="button" data-todo-action="toggle" data-id="${esc(t.id)}" data-day="${d}" aria-pressed="${isDone}" aria-label="تبديل الإنجاز">${isDone?"✓":""}</button><div class="todo-task-copy"><strong>${esc(t.title)}</strong><div class="todo-meta"><span class="todo-tag ${subject}">${esc(t.subject||"عام")}</span>${repeat?'<span class="todo-tag todo-repeat">يومياً ↻</span>':""}<span class="todo-tag ${priority}">${t.priority==="high"?"أولوية عالية":t.priority==="low"?"منخفضة":"متوسطة"}</span><span class="todo-tag todo-kind">${t.allDay?"خلال اليوم":"مهمة محددة"}</span>${showDate?`<span class="todo-tag todo-kind">${dateLabel(d)}</span>`:""}</div></div><button class="todo-remove" type="button" data-todo-action="delete" data-id="${esc(t.id)}" aria-label="حذف">×</button></article>`;
}
function visible(){
 const d=today();
 if(filter==="today")return tasks.filter(t=>active(t,d));
 if(filter==="recurring")return tasks.filter(t=>t.repeat==="daily");
 if(filter==="upcoming")return tasks.filter(t=>t.repeat!=="daily"&&t.date>=d).sort((a,b)=>a.date.localeCompare(b.date));
 return [...tasks].sort((a,b)=>(a.repeat==="daily"?a.startDate:a.date).localeCompare(b.repeat==="daily"?b.startDate:b.date));
}
export function renderTodoPage(){
 const d=today(), todays=tasks.filter(t=>active(t,d)), finished=todays.filter(t=>done(t,d)).length, pct=todays.length?Math.round(finished/todays.length*100):0, list=visible();
 const groups=filter==="upcoming"?[...new Set(list.map(t=>t.date))].map(day=>({day,items:list.filter(t=>t.date===day),title:dateLabel(day)})):[{day:d,items:list,title:filter==="today"?"مهام اليوم":filter==="recurring"?"المهام التكرارية":"كل المهام"}];
 const rendered=groups.map(g=>`<section class="todo-group"><header><h2>${g.title}</h2><span>${g.items.length} مهام</span></header>${g.items.length?g.items.map(t=>card(t,g.day,filter==="upcoming")).join(""):'<div class="todo-empty">ما في مهام هون حالياً — أضف مهمة جديدة.</div>'}</section>`).join("");
 return `<section class="page-view todo-view"><header class="page-heading"><div><p class="eyebrow">خطوة صغيرة كل يوم</p><h1>قائمة المهام</h1><p class="page-subtitle">رتّب دراستك وتابع إنجازك حسب الأولوية.</p></div><span class="todo-mark">✓</span></header>
 <section class="todo-progress-card"><div><span class="eyebrow">إنجاز اليوم</span><strong>${finished} <small>من ${todays.length} مهام</small></strong><p>${pct===100&&todays.length?"رائع! أنهيت كل مهام اليوم.":"كل مهمة منجزة بتقرّبك من هدفك."}</p></div><div class="todo-progress-side"><div class="todo-progress-track"><i style="width:${pct}%"></i></div><b>${pct}٪</b></div><footer><span>↻ ${tasks.filter(t=>t.repeat==="daily").length} مهام تكرارية</span><span>◷ ${tasks.filter(t=>t.repeat!=="daily").length} مهام بتاريخ محدد</span></footer></section>
 <section class="todo-create"><header><div><p class="eyebrow">نظّم التزاماتك</p><h2>إضافة مهمة</h2></div><b>+</b></header><form data-todo-form class="todo-form">
 <label class="todo-title-field">اسم المهمة<input name="title" required maxlength="120" placeholder="مثلاً: حل تمارين المحاضرة الثالثة"></label>
 <label>المادة<select name="subject"><option>نظم التشغيل</option><option>التحليل 2</option><option>التحليل 3</option><option>عام</option></select></label>
 <label>التكرار<select name="repeat"><option value="once">مرة واحدة</option><option value="daily">كل يوم</option></select></label>
 <label>تاريخ البداية / التنفيذ<input name="date" type="date" value="${d}" required></label>
 <label>حتى تاريخ (للتكرار)<input name="endDate" type="date" value="${shift(d,10)}"></label>
 <label>الأولوية<select name="priority"><option value="high">عالية</option><option value="medium" selected>متوسطة</option><option value="low">منخفضة</option></select></label>
 <label class="todo-all-day"><input name="allDay" type="checkbox" checked><span><b>مهمة خلال اليوم</b><small>بدون ساعة محددة، أنجزها بأي وقت.</small></span></label>
 <button class="button button-primary" type="submit">+ إضافة المهمة</button></form></section>
 <div class="todo-toolbar"><div><h2>مهامك</h2><p>اختر طريقة العرض المناسبة.</p></div><div class="todo-filters"><button data-todo-filter="today" class="${filter==="today"?"active":""}">اليوم</button><button data-todo-filter="upcoming" class="${filter==="upcoming"?"active":""}">القادمة</button><button data-todo-filter="recurring" class="${filter==="recurring"?"active":""}">التكرارية</button><button data-todo-filter="all" class="${filter==="all"?"active":""}">الكل</button></div></div>
 <div class="todo-list">${rendered}</div></section>`;
}
export async function handleTodoAction(target){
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
 tasks.unshift({id:crypto.randomUUID?crypto.randomUUID():"task-"+Date.now(),title,subject:String(data.get("subject")||"عام"),repeat,date,startDate:date,endDate:repeat==="daily"?end:"",allDay:data.has("allDay"),priority:String(data.get("priority")||"medium"),done:false,doneDates:[]});
 await save();form.reset();return true;
}