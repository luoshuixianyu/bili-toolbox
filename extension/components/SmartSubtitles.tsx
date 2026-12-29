import { useEffect, useRef, useState } from 'react';
import type { LineView } from '../lib/messaging/protocol';

interface Options {
  enabled: boolean; correct: boolean; translate: boolean; segment: boolean;
  target: string; correctionMode: 'daily' | 'lyrics';
}
interface Status {
  options: Options; configVersion: number; session?: string; revision: number;
  metrics?: { cached: number; changed: number; editHits: number }; lines?: LineView[]; done: number; total: number; busy: boolean; error: string;
}
export interface Preview { session?: string; lines: LineView[] }

export function SmartSubtitles({ endpoint, preview }: { endpoint: string; preview: (data: Preview) => void }) {
  const [status, setStatus] = useState<Status>();
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const writing = useRef(false);
  const revision = useRef(-1);
  const generation = useRef(0);
  const base = endpoint.replace(/\/+$/, '');
  const local = /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/i.test(base);

  async function update(change?: Partial<Options>) {
    if (writing.current) return;
    writing.current = !!change;
    const token = ++generation.current;
    if (change) setSaving(true);
    try {
      const response = await fetch(base + '/api/ai?revision=' + revision.current, {
        method: change ? 'POST' : 'GET',
        headers: { 'Content-Type': 'application/json', 'X-Toolbox-AI': '1' },
        body: change ? JSON.stringify({ action: 'quick', configVersion: status?.configVersion, options: change }) : undefined,
        signal: AbortSignal.timeout(4500), redirect: 'error', cache: 'no-store',
      });
      if (response.status === 404) throw new Error('请重启新版网关');
      const data: Status = await response.json();
      if (token !== generation.current) return;
      if (!response.ok) throw new Error(data.error);
      setStatus(data);
      if (change) setError('');
      if (data.lines || (!data.session && revision.current !== data.revision)) {
        revision.current = data.revision;
        preview({ session: data.session, lines: data.lines ?? [] });
      }
    } catch (e) {
      if (token !== generation.current) return;
      if (change) setError(e instanceof Error ? e.message : '保存失败');
      else {
        revision.current = -1;
        setStatus(undefined);
        preview({ lines: [] });
      }
    } finally { if (change) { writing.current = false; setSaving(false); } }
  }

  useEffect(() => {
    if (!local || saving) return;
    let closed = false;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      await update();
      if (!closed) timer = setTimeout(poll, 1200);
    };
    void poll();
    return () => { closed = true; clearTimeout(timer); };
  }, [saving, local]);
  useEffect(() => () => { ++generation.current; preview({ lines: [] }); }, []);

  if (!local) return <div className="tb-muted">智能字幕仅支持本机 HTTP 网关。</div>;
  const options = status?.options;
  const langs: Record<string,string> = {
    简体中文:'简体中文', 繁體中文:'繁體中文', English:'英语', 日本語:'日语', 한국어:'韩语',
    fr:'法语', de:'德语', es:'西班牙语', ru:'俄语', pt:'葡萄牙语',
  };
  const toggle = (key: 'enabled'|'translate'|'correct'|'segment', label: string) => options && (
    <label className="tb-check">
      <input type="checkbox" checked={options[key]} aria-expanded={key === 'enabled' ? options.enabled : undefined}
        onChange={e => {
          const checked = e.target.checked;
          const patch: Partial<Options> = { [key]:checked };
          if (key === 'enabled' && checked && !options.correct && !options.segment) patch.correct = true;
          if (!checked && ((key === 'correct' && !options.segment) || (key === 'segment' && !options.correct))) patch.enabled = false;
          void update(patch);
        }}/>{label}
    </label>
  );
  const active = options?.enabled || options?.translate;
  const task = options?.translate ? options.enabled ? '处理与翻译' : '翻译' : '处理';
  const metrics = status?.metrics;
  const progress = status && active && status.total > 0
    ? status.busy ? task + ' ' + status.done + '/' + status.total
      : status.done === status.total ? '完成 ' + status.done + ' 句' +
        (options?.enabled && options.correct && metrics?.changed != null ? ' · 改动 ' + metrics.changed : '')
      : '完成 ' + status.done + '/' + status.total
    : '';
  return <section className="tb-card tb-smart">
    <div className="tb-smart-head">
      <strong>字幕处理</strong>
      <span className="tb-muted" title={metrics ? `整句缓存 ${metrics.cached} · 复用校正 ${metrics.editHits || 0}` : undefined}>
        {saving ? '同步中…' : !status ? '网关未连接' : progress}</span>
      <a href={base + '/settings'} target="_blank" rel="noreferrer">后端管理 ↗</a>
    </div>
    {status?.busy && <progress aria-label={task} value={status.done} max={status.total || 1}/>}
    {options && status?.configVersion && <fieldset disabled={saving}>
      {toggle('enabled','智能字幕')}
      {toggle('translate','双语翻译')}
      {options.enabled && <div className="tb-ai-options">
        {toggle('correct','校正原文')}
        {toggle('segment','智能断句')}
        {options.correct && (options.correctionMode ?
          <div className="tb-modes" role="group" aria-label="原文校正模式">
            {(['daily','lyrics'] as const).map(mode =>
              <button type="button" key={mode} aria-pressed={mode === options.correctionMode}
                onClick={()=>{ if (mode !== options.correctionMode) void update({correctionMode:mode}); }}>
                {mode === 'daily' ? '日常模式' : '歌词模式'}
              </button>)}
          </div> : <small className="tb-muted">重启新版网关后可选择校正模式</small>)}
      </div>}
      {options.translate && <label className="tb-row tb-language">目标语言
        <select className="tb-select" value={options.target} onChange={e=>void update({target:e.target.value})}>
          {!Object.hasOwn(langs,options.target) && <option>{options.target}</option>}
          {Object.entries(langs).map(([code,label])=><option key={code} value={code}>{label}</option>)}
        </select>
      </label>}
    </fieldset>}
    {status && !status.configVersion && <div className="tb-muted">请重启新版网关</div>}
    {(error || status?.error) && <div role="alert" className="tb-notice warn">{error || status?.error}</div>}
  </section>;
}
