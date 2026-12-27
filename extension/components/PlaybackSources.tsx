import { useEffect, useRef, useState } from 'react';

interface Source {
  id: string;
  title: string;
  paused: boolean;
  t: number;
  number: number;
}
interface SourceList {
  active: string | null;
  locked: string | null;
  sources: Source[];
}

function label(source: Source) {
  const seconds = Math.max(0, Math.floor(source.t));
  return `#${source.number} · ${source.paused ? '暂停' : '播放'} ${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')} · ${source.title}`;
}

export function PlaybackSources({ endpoint }: { endpoint: string }) {
  const [list, setList] = useState<SourceList | null>(null);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const version = useRef(0);
  const url = endpoint.replace(/\/+$/, '') + '/api/sources';

  useEffect(() => {
    if (saving) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      const request = ++version.current;
      try {
        const response = await fetch(url, { signal: controller.signal, cache: 'no-store' });
        if (request !== version.current) return;
        if (response.status === 404) {
          setList(null);
          setError('请重启新版网关以使用播放来源选择。');
          return;
        }
        if (!response.ok) throw new Error();
        const data: SourceList = await response.json();
        if (request === version.current) setList(data);
      } catch {
        if (request === version.current) setList(null);
      } finally {
        if (!controller.signal.aborted) timer = setTimeout(poll, 1500);
      }
    };
    void poll();
    return () => { ++version.current; controller.abort(); clearTimeout(timer); };
  }, [url, saving]);

  async function choose(id: string) {
    ++version.current;
    setSaving(true);
    setError('');
    try {
      const response = await fetch(url, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: id || null }),
      });
      if (!response.ok) throw new Error();
      setList(await response.json());
    } catch {
      setError('切换失败，请检查网关和播放页面后重试。');
    } finally {
      setSaving(false);
    }
  }

  const active = list?.sources.find((s) => s.id === list.active);
  if (!active || !list) return error ? <div className="tb-notice warn">{error}</div> : null;
  return (
    <section className="tb-card">
      <label className="tb-row">
        <span>播放来源</span>
        <select className="tb-select" value={list.locked ?? ''} disabled={saving}
          onChange={(event) => void choose(event.target.value)}>
          <option value="">自动跟随</option>
          {list.sources.map((source) => <option key={source.id} value={source.id}>锁定 {label(source)}</option>)}
        </select>
      </label>
      <div className="tb-title-line" title={active.title}>网关输出 {label(active)}</div>
      <div className="tb-muted">控制桌面歌词窗和外部输出。下方字幕预览跟随当前标签页。</div>
      {error && <div className="tb-notice warn">{error}</div>}
    </section>
  );
}
