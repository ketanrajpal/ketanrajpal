// Pocket returns a map of summarization IDs. Only the selected document's
// authored Markdown belongs in the reader or its full-text index.
function text(value) {
  return typeof value==='string'?value.trim():'';
}
function documentText(entry){
  if(typeof entry==='string')return text(entry);
  const summary=entry?.v2?.summary??entry?.summary??entry;
  const authored=text(summary?.markdown)||text(summary?.text)||text(summary);
  if(authored)return authored;
  // Legacy summaries can be plain, named sections. Never stringify unknown fields.
  const sections=[];
  for(const [key,value] of Object.entries(summary||{})){
    if(!/^(overview|topics|highlights|key points|decisions|next steps|discussion points|notes|open questions)$/i.test(key.replaceAll('_',' ')))continue;
    const body=Array.isArray(value)?value.map(text).filter(Boolean).map(s=>'- '+s).join('\n'):text(value);
    if(body)sections.push('## '+key.replaceAll('_',' ')+'\n\n'+body);
  }
  return sections.join('\n\n');
}
function timestamp(entry){
  return Date.parse(entry?.updatedAt)||Date.parse(entry?.createdAt)||0;
}
function openTasks(entry){
  const items=(entry?.v2??entry)?.actionItems?.actions;
  if(!Array.isArray(items))return null;
  const labels=new Map();
  for(const a of items){
    if(!a||text(a.assignee).toLowerCase()!=='me')continue;
    if([a.isCompleted,a.is_completed].some(v=>v===true||v==='true'||v===1))continue;
    if(a.status&&!/^(todo|open|pending|in_progress)$/i.test(a.status))continue;
    const label=text(a.label)||text(a.payload?.reminder);
    if(label)labels.set(label.toLowerCase(),label);
  }
  return [...labels.values()];
}
export function meetingNotes(input){
  const entries=Array.isArray(input)?input:[input,...(input&&typeof input==='object'?Object.values(input).filter(x=>x&&typeof x==='object'&&!Array.isArray(x)&&('v2' in x||'summary' in x||'markdown' in x)):[])];
  const available=entries.filter(entry=>{
    const status=entry?.processingStatus??entry?.v2SummaryStatus?.status;
    return !status||/^(completed|complete|success)$/i.test(status);
  }).sort((a,b)=>timestamp(b)-timestamp(a));
  for(const entry of available){
    const summary=documentText(entry);
    if(summary)return {summary:summary.replace(/\r\n?/g,'\n'),tasks:openTasks(entry)};
  }
  return {summary:'',tasks:null};
}
