'use strict';

const DEFAULT_ERROR_PATTERNS = [
  /FAILURE:\s+Build failed/i, /What went wrong:/i, /Execution failed for task/i,
  /Could not resolve all files/i, /Could not find method/i, /A problem occurred/i,
  /(^|\s)(e:|error:|fatal error:)/i, /\.dart:\d+:\d+:\s*Error/i,
  /Exception in thread/i, /Unhandled exception/i, /NoSuchMethodError/i,
  /Compilation failed/i, /BUILD FAILED/i, /Gradle task .* failed/i,
  /pub get failed/i, /Because .* depends on/i, /Version solving failed/i,
  /^\s*Error:/i, /^\s*Warning:/i
];
function sliceBuildLog(input, maxChars = 24000, contextLines = 5) {
  const lines=String(input||'').replace(/\u001b\[[0-9;]*m/g,'').split(/\r?\n/);
  if (lines.join('\n').length <= maxChars) return lines.join('\n');
  const chosen=new Set();
  for(let i=0;i<lines.length;i++) if(DEFAULT_ERROR_PATTERNS.some(pattern=>pattern.test(lines[i]))) {
    for(let j=Math.max(0,i-contextLines);j<=Math.min(lines.length-1,i+contextLines);j++) chosen.add(j);
  }
  if(chosen.size===0) {
    for(let i=Math.max(0,lines.length-180);i<lines.length;i++) chosen.add(i);
  }
  const sorted=[...chosen].sort((a,b)=>a-b); const segments=[]; let previous=-2;
  for(const index of sorted) {
    if(index>previous+1) segments.push('… omitted unrelated build output …');
    segments.push(`${index+1}: ${lines[index]}`); previous=index;
  }
  let result=segments.join('\n');
  if(result.length>maxChars) {
    const tail=result.slice(-Math.max(0,maxChars-600));
    result=`[Relevant build log excerpt trimmed to ${maxChars} characters]\n${tail}`;
  }
  return result;
}
module.exports={sliceBuildLog,DEFAULT_ERROR_PATTERNS};
