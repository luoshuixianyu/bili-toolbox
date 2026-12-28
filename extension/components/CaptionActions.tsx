import { useEffect, useRef, useState } from 'react';
import type { LineView } from '../lib/messaging/protocol';
import { downloadSubtitles } from '../lib/lyric/export';
import { formatTime } from './hooks';

interface Props { endpoint: string; title: string; lines: LineView[] }

export function CaptionActions({ endpoint, title, lines }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const pending = useRef<AbortController | null>(null);
  const [mode, setMode] = useState<'summary'|'question'>('summary');
  const [question, setQuestion] = useState('');
  const [answers, setAnswers] = useState({summary:'',question:''});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [exportError, setExportError] = useState('');
  const [copied, setCopied] = useState(false);
  const base = endpoint.replace(/\/+$/, '');
  const local = /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/i.test(base);
  const answer = answers[mode];
  useEffect(() => () => pending.current?.abort(), []);

  async function send() {
    if (pending.current || !local) return;
    const transcript = lines.filter(l=>l.text.trim()).map(l=>'['+formatTime(l.from)+'] '+l.text).join('\n');
    const body = JSON.stringify({ action:'assist', mode, transcript, question:mode==='question'?question.trim():undefined });
    if (new Blob([body]).size > 2*1024*1024) return setError('完整字幕超过网关的 2 MiB 限制，未发送。');
    const controller = new AbortController();
    pending.current = controller;
    setError('');
    setBusy(true);
    setCopied(false);
    setAnswers(old=>({...old,[mode]:''}));
    const timeout = setTimeout(()=>controller.abort('timeout'),125000);
    try {
      const response = await fetch(base+'/api/ai', {method:'POST', body, redirect:'error', signal:controller.signal,
        headers:{'X-Toolbox-AI':'1','Content-Type':'application/json'}});
      const data = await response.json();
      if (!response.ok || !data.answer) throw Error(data.error==='Unknown action' ? '请重启新版网关' : data.error || '模型未返回内容');
      if (!controller.signal.aborted) setAnswers(old=>({...old,[mode]:data.answer}));
    } catch (e) {
      if (controller.signal.reason==='timeout') setError('生成超时，请重试');
      else if (!controller.signal.aborted) setError(e instanceof TypeError ? '无法连接，请检查本机网关' : String((e as Error).message));
    } finally {
      clearTimeout(timeout);
      pending.current = null;
      setBusy(false);
    }
  }

  return <div className="tb-caption-actions">
    <button className="tb-btn mini" disabled={!lines.length} aria-haspopup="dialog"
      onClick={()=>{setCopied(false);setError('');dialog.current?.showModal();}}>✦ AI 总结 / 提问</button>
    <button className="tb-btn mini" disabled={!lines.length} title="下载整轨 SRT，包含已有译文"
      onClick={()=>{
        try { downloadSubtitles(title,lines,'srt',true); setExportError(''); }
        catch(e) { setExportError((e as Error).message); }
      }}>导出字幕</button>
    {exportError && <span role="alert">{exportError}</span>}
    <dialog className="tb-assist" ref={dialog} aria-label="AI 字幕助手" onClose={()=>pending.current?.abort()}>
      <div className="tb-smart-head"><strong>✦ AI 字幕助手</strong>
        <button className="tb-btn mini" style={{marginLeft:'auto'}} onClick={()=>dialog.current?.close()}>关闭</button>
      </div>
      <div className="tb-modules">
        {(['summary','question'] as const).map(key=><button key={key} disabled={busy} aria-pressed={mode===key}
          className={'tb-module-chip'+(mode===key?' active':'')}
          onClick={()=>{setMode(key);setCopied(false);setError('');}}>{key==='summary'?'视频总结':'自定义提问'}</button>)}
      </div>
      <div className="tb-title-line">{title || '当前视频'}</div>
      {mode==='question' && <textarea aria-label="问题" rows={4} disabled={busy} value={question} maxLength={2000}
        placeholder="想了解视频中的哪些内容？" onChange={e=>{
          setQuestion(e.target.value); setAnswers(old=>({...old,question:''}));setCopied(false);
        }}/>}
      <div className="tb-muted">{local ? <>确认后将整轨字幕发给<a href={base+'/settings'} target="_blank" rel="noreferrer">后端配置的模型</a>，可能产生费用。</> : '请使用本机网关。'}</div>
      {error && <div className="tb-notice warn" role="alert">{error}</div>}
      {busy ? <button className="tb-btn" onClick={()=>pending.current?.abort()}>生成中 · 停止</button> :
        <button className="tb-btn primary" disabled={!local || !lines.length || (mode==='question'&&!question.trim())}
          onClick={()=>void send()}>{mode==='summary'?'确认生成总结':'确认发送问题'}</button>}
      {answer && <><div className="tb-answer" role="status">{answer}</div>
        <button className="tb-btn" onClick={()=>void navigator.clipboard.writeText(answer).then(()=>setCopied(true),
          ()=>setError('复制失败，请选中文字复制'))}>{copied?'已复制':'复制结果'}</button></>}
    </dialog>
  </div>;
}
