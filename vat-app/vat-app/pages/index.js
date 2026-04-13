import { useEffect, useRef, useState } from 'react';
import Head from 'next/head';

const PERIOD_MONTHS = { 1: [1,2,3], 2: [1,2,3,4,5,6], 3: [7,8,9], 4: [10,11,12] };
const PERIOD_LABEL  = { 1:'1기 예정', 2:'1기 확정', 3:'2기 예정', 4:'2기 확정' };
const MON = m => `${m}월`;

export default function Home() {
  const [corpName, setCorpName]   = useState('');
  const [taxYear, setTaxYear]     = useState('2025');
  const [taxPeriod, setTaxPeriod] = useState('4');
  const [files, setFiles]         = useState([]);
  const [running, setRunning]     = useState(false);
  const [progress, setProgress]   = useState({ pct: 0, label: '', steps: [] });
  const [result, setResult]       = useState(null);
  const [dragOver, setDragOver]   = useState(false);
  const fileInputRef = useRef();

  const months = PERIOD_MONTHS[taxPeriod];

  // ── 파일 추가 ──────────────────────────────────────────
  function addFiles(list) {
    Array.from(list).forEach(file => {
      const ext = file.name.split('.').pop().toLowerCase();
      const isImg = ['jpg','jpeg','png'].includes(ext);
      const isXl  = ['xlsx','xls','csv'].includes(ext);
      if (!isImg && !isXl) return;
      const id = `${Date.now()}-${Math.random()}`;
      const entry = { id, file, name: file.name, ext, isImg, isXl, status: 'ready', errMsg: '' };
      setFiles(prev => [...prev, entry]);
    });
  }

  function removeFile(id) { setFiles(prev => prev.filter(f => f.id !== id)); }

  function setFileStatus(id, status, errMsg = '') {
    setFiles(prev => prev.map(f => f.id === id ? { ...f, status, errMsg } : f));
  }

  // ── 진행 상태 ──────────────────────────────────────────
  function addStep(msg, st = 'active') {
    setProgress(prev => ({ ...prev, steps: [...prev.steps, { msg, st }] }));
  }
  function doneLastStep(st = 'done') {
    setProgress(prev => {
      const steps = [...prev.steps];
      if (steps.length) steps[steps.length - 1] = { ...steps[steps.length - 1], st };
      return { ...prev, steps };
    });
  }
  function setProg(pct, label) {
    setProgress(prev => ({ ...prev, pct, label }));
  }

  // ── 실행 ───────────────────────────────────────────────
  async function runAll() {
    if (!files.length) { alert('파일을 업로드해주세요.'); return; }
    setRunning(true);
    setResult(null);
    setProgress({ pct: 0, label: '시작 중...', steps: [] });

    const corp   = corpName || '(법인명)';
    const period = parseInt(taxPeriod);
    const year   = parseInt(taxYear) || 2025;
    const mStr   = months.join(', ');
    const all    = [];
    const aiLines = [];

    for (let i = 0; i < files.length; i++) {
      const f = files[i];
      setProg(Math.round(i / files.length * 80), `분석 중 (${i+1}/${files.length}): ${f.name}`);
      addStep(`${f.name} 분석 중...`);
      setFileStatus(f.id, 'processing');

      try {
        const res = f.isImg
          ? await analyzeImage(f.file, f.name, mStr)
          : await analyzeExcel(f.file, f.name, mStr);

        if (res && res.length) {
          all.push(...res);
          const names = res.map(r => r.channelName).join(', ');
          const tot = res.reduce((s,r) => s + months.reduce((ss,m) => ss+(r.data[m]?.card||0)+(r.data[m]?.cash||0)+(r.data[m]?.other||0), 0), 0);
          doneLastStep('done');
          addStep(`→ ${names} (${tot.toLocaleString()}원)`, 'done');
          aiLines.push(`• ${f.name}: ${names}`);
        } else {
          doneLastStep('err');
          addStep('→ 인식 실패', 'err');
        }
        setFileStatus(f.id, 'done');
      } catch(err) {
        doneLastStep('err');
        addStep(`→ 오류: ${err.message}`, 'err');
        setFileStatus(f.id, 'error', err.message);
      }
    }

    setProg(90, '채널 병합 중...');
    addStep('동일 채널 병합 및 집계...', 'active');

    const merged = {};
    all.forEach(({ channelName, data }) => {
      if (!merged[channelName]) merged[channelName] = {};
      months.forEach(m => {
        if (!merged[channelName][m]) merged[channelName][m] = { card:0, cash:0, other:0 };
        merged[channelName][m].card  += data[m]?.card  || 0;
        merged[channelName][m].cash  += data[m]?.cash  || 0;
        merged[channelName][m].other += data[m]?.other || 0;
      });
    });
    const channels = Object.entries(merged).map(([name, data]) => ({ name, data }));

    doneLastStep('done');
    setProg(100, '완료!');
    setResult({ channels, months, year, period, corp, aiLines });
    setRunning(false);
  }

  // ── Claude API 호출 (프록시 경유) ──────────────────────
  function buildPrompt(mStr) {
    return `이 자료에서 전자상거래 플랫폼별 부가세 신고용 매출 금액을 추출하세요.

규칙:
- 채널명 인식: 카카오페이, 네이버파이낸셜/스마트스토어, 쿠팡/로켓그로스, 토스페이먼츠 등
- 하나의 자료에 여러 채널이 있을 수 있음
- 건별 데이터는 월별 합산
- 카드 = 신용카드+체크카드+휴대폰결제 합산
- 현금영수증 = 소득공제+지출증빙 합산 (발행제외 제외)
- 기타 = 나머지 과세매출
- 금액은 공급대가(VAT포함) 기준, 정수
- 대상 월: ${mStr}
- 해당 월 없으면 0

반드시 아래 JSON만 출력 (다른 텍스트 없이):
{"channels":[{"channelName":"채널명","data":{"10":{"card":0,"cash":0,"other":0},"11":{"card":0,"cash":0,"other":0},"12":{"card":0,"cash":0,"other":0}}}]}`;
  }

  async function callClaude(body) {
    const res = await fetch('/api/claude', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error?.message || data.error || '알 수 없는 오류');
    return data;
  }

  async function analyzeImage(file, fname, mStr) {
    const b64 = await fileToBase64(file);
    const mt  = file.type || 'image/jpeg';
    const data = await callClaude({
      model: 'claude-sonnet-4-20250514',
      max_tokens: 1000,
      messages: [{ role:'user', content: [
        { type:'image', source:{ type:'base64', media_type:mt, data: b64.split(',')[1] } },
        { type:'text',  text: buildPrompt(mStr) }
      ]}],
    });
    return parseCh(data.content?.find(c=>c.type==='text')?.text || '', months);
  }

  async function analyzeExcel(file, fname, mStr) {
    const XLSX = (await import('https://cdn.jsdelivr.net/npm/xlsx@0.18.5/xlsx.mjs')).default;
    const buf  = await file.arrayBuffer();
    const wb   = XLSX.read(buf, { type:'array', cellDates:true, raw:false });
    let txt = '';
    wb.SheetNames.forEach(sn => {
      txt += `[시트: ${sn}]\n`;
      const rows = XLSX.utils.sheet_to_json(wb.Sheets[sn], { header:1, defval:'' });
      rows.slice(0,300).forEach(row => { txt += row.slice(0,20).map(c=>String(c)).join('\t') + '\n'; });
      txt += '\n';
    });
    if (txt.length > 10000) txt = txt.slice(0,10000) + '\n...(생략)';
    const data = await callClaude({
      model: 'claude-sonnet-4-20250514',
      max_tokens: 1000,
      messages: [{ role:'user', content: `파일명: ${fname}\n\n${txt}\n\n${buildPrompt(mStr)}` }],
    });
    return parseCh(data.content?.find(c=>c.type==='text')?.text || '', months);
  }

  function fileToBase64(file) {
    return new Promise((res, rej) => {
      const r = new FileReader();
      r.onload = e => res(e.target.result);
      r.onerror = rej;
      r.readAsDataURL(file);
    });
  }

  function parseCh(text, months) {
    const m = text.match(/\{[\s\S]*\}/);
    if (!m) return null;
    let p; try { p = JSON.parse(m[0]); } catch { return null; }
    if (!Array.isArray(p.channels)) return null;
    return p.channels.map(ch => {
      const data = {};
      months.forEach(m => {
        const v = ch.data?.[String(m)] || ch.data?.[m] || {};
        data[m] = { card: Math.round(+v.card||0), cash: Math.round(+v.cash||0), other: Math.round(+v.other||0) };
      });
      return { channelName: ch.channelName || '기타', data };
    });
  }

  // ── 엑셀 다운로드 ──────────────────────────────────────
  async function downloadExcel() {
    if (!result) return;
    const XLSX = (await import('https://cdn.jsdelivr.net/npm/xlsx@0.18.5/xlsx.mjs')).default;
    const { channels, months, year, period, corp } = result;
    const pl = PERIOD_LABEL[period];
    const wb = XLSX.utils.book_new();

    const d = [];
    d.push([`${corp} ${year}년 ${pl} 부가가치세 매출자료 정리`]);
    d.push([]);
    d.push(['채널', '구분', ...months.map(MON), '합계']);
    channels.forEach(ch => {
      [['카드','card'],['현금영수증','cash'],['기타','other']].forEach(([lbl,k],li) => {
        const vals = months.map(m => ch.data[m]?.[k] || 0);
        d.push([li===0 ? ch.name : '', lbl, ...vals, vals.reduce((a,b)=>a+b,0)]);
      });
      const sv = months.map(m=>(ch.data[m]?.card||0)+(ch.data[m]?.cash||0)+(ch.data[m]?.other||0));
      d.push(['', '소계', ...sv, sv.reduce((a,b)=>a+b,0)]);
      d.push([]);
    });
    [['카드','card'],['현금영수증','cash'],['기타','other']].forEach(([lbl,k],li) => {
      const vals = months.map(m=>channels.reduce((s,ch)=>s+(ch.data[m]?.[k]||0),0));
      d.push([li===0?'전체 합계':'', lbl, ...vals, vals.reduce((a,b)=>a+b,0)]);
    });
    const gv = months.map(m=>channels.reduce((s,ch)=>s+(ch.data[m]?.card||0)+(ch.data[m]?.cash||0)+(ch.data[m]?.other||0),0));
    d.push(['','합계',...gv,gv.reduce((a,b)=>a+b,0)]);

    const ws = XLSX.utils.aoa_to_sheet(d);
    ws['!cols'] = [{wch:26},{wch:12},...months.map(()=>({wch:14})),{wch:14}];
    XLSX.utils.book_append_sheet(wb, ws, '매출자료정리');

    const d2 = [];
    d2.push([`${corp} ${year}년 ${pl} 공급가액·부가세 구분`]);
    d2.push([]);
    d2.push(['채널','구분',...months.map(m=>MON(m)+' 공급가액'),...months.map(m=>MON(m)+' 부가세'),'공급가액 합계','부가세 합계']);
    channels.forEach(ch => {
      [['카드','card'],['현금영수증','cash'],['기타','other']].forEach(([lbl,k],li) => {
        const sup = months.map(m=>Math.round((ch.data[m]?.[k]||0)/1.1));
        const vat = months.map(m=>Math.round((ch.data[m]?.[k]||0)/11));
        d2.push([li===0?ch.name:'', lbl, ...sup, ...vat, sup.reduce((a,b)=>a+b,0), vat.reduce((a,b)=>a+b,0)]);
      });
      d2.push([]);
    });
    const ws2 = XLSX.utils.aoa_to_sheet(d2);
    ws2['!cols'] = [{wch:26},{wch:12},...Array(months.length*2+2).fill({wch:14})];
    XLSX.utils.book_append_sheet(wb, ws2, '공급가액_부가세');

    XLSX.writeFile(wb, `${corp}_${year}년_${pl}_매출자료정리.xlsx`);
  }

  // ── UI 헬퍼 ────────────────────────────────────────────
  const fmt = n => n ? Math.round(n).toLocaleString() : '-';

  const FILE_ICON  = { pending:'○', ready:'◉', processing:'◌', done:'●', error:'✕' };
  const FILE_LABEL = { pending:'준비 중', ready:'준비됨', processing:'분석 중', done:'완료', error:'오류' };

  // ── 렌더 ───────────────────────────────────────────────
  return (
    <>
      <Head>
        <title>부가세 매출자료 정리</title>
        <meta name="viewport" content="width=device-width, initial-scale=1" />
      </Head>

      <style>{`
        *{box-sizing:border-box;margin:0;padding:0}
        body{background:#f5f4f0;color:#1a1714;font-family:'Noto Sans KR',sans-serif;font-size:14px;min-height:100vh}
        header{background:#1a1714;color:#fff;padding:0 28px;height:52px;display:flex;align-items:center;gap:12px;position:sticky;top:0;z-index:100}
        .mark{width:28px;height:28px;background:#2563eb;border-radius:6px;display:flex;align-items:center;justify-content:center;font-size:11px;font-weight:700;color:#fff;flex-shrink:0}
        h1{font-size:14px;font-weight:600}
        .sub{font-size:12px;color:rgba(255,255,255,.35);margin-left:6px}
        .main{max-width:800px;margin:0 auto;padding:24px 16px 60px}
        .card{background:#fff;border:1px solid #e2ddd8;border-radius:10px;margin-bottom:12px;overflow:hidden}
        .card-head{padding:12px 18px;border-bottom:1px solid #e2ddd8;display:flex;align-items:center;gap:9px}
        .card-head h2{font-size:13px;font-weight:600}
        .sn{width:20px;height:20px;border-radius:50%;background:#1a1714;color:#fff;font-size:10px;font-weight:700;display:flex;align-items:center;justify-content:center;flex-shrink:0}
        .hint{font-size:11px;color:#a09890;margin-left:4px}
        .card-body{padding:16px 18px}
        .form-row{display:flex;gap:12px;flex-wrap:wrap}
        .fi-f{display:flex;flex-direction:column;gap:4px;flex:1;min-width:130px}
        .fi-f label{font-size:11px;font-weight:600;color:#6b6460;text-transform:uppercase;letter-spacing:.4px}
        input[type=text],input[type=number],select{background:#f0ede8;border:1px solid #e2ddd8;border-radius:7px;padding:8px 11px;color:#1a1714;font-family:inherit;font-size:13px;outline:none;width:100%;transition:border-color .15s}
        input:focus,select:focus{border-color:#2563eb;box-shadow:0 0 0 3px rgba(37,99,235,.1)}
        .dropzone{border:2px dashed #d0cac3;border-radius:10px;padding:28px 16px;text-align:center;cursor:pointer;background:#f0ede8;position:relative;transition:all .15s}
        .dropzone.over,.dropzone:hover{border-color:#2563eb;background:#eff6ff}
        .dropzone input{position:absolute;inset:0;opacity:0;cursor:pointer;width:100%;height:100%}
        .dz-t{font-size:14px;font-weight:600;margin-bottom:4px}
        .dz-s{font-size:12px;color:#a09890}
        .dz-s b{color:#2563eb}
        .flist{margin-top:10px;display:flex;flex-direction:column;gap:4px}
        .fr{display:flex;align-items:center;gap:8px;padding:7px 11px;border-radius:7px;border:1px solid #e2ddd8;background:#fff;font-size:12px}
        .fr.proc{background:#fffbeb;border-color:#fcd34d}
        .fr.done{background:#f0fdf4;border-color:#86efac}
        .fr.err{background:#fef2f2;border-color:#fca5a5}
        .fr-info{flex:1;min-width:0}
        .fr-name{font-weight:500;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
        .fr-detail{font-size:11px;color:#a09890;margin-top:1px}
        .fr-st{font-size:11px;font-weight:600;flex-shrink:0}
        .fr.proc .fr-st{color:#d97706}.fr.done .fr-st{color:#16a34a}.fr.err .fr-st{color:#dc2626}
        .rm{width:18px;height:18px;border-radius:50%;border:1px solid #e2ddd8;background:transparent;color:#a09890;cursor:pointer;font-size:10px;display:flex;align-items:center;justify-content:center;flex-shrink:0}
        .rm:hover{background:#fef2f2;color:#dc2626;border-color:#fca5a5}
        @keyframes spin{to{transform:rotate(360deg)}}
        .spinner{width:13px;height:13px;border:2px solid #fcd34d;border-top-color:#d97706;border-radius:50%;animation:spin .6s linear infinite;flex-shrink:0}
        .btn-run{width:100%;background:#1a1714;color:#fff;border:none;border-radius:10px;padding:14px;font-family:inherit;font-size:14px;font-weight:600;cursor:pointer;transition:background .15s}
        .btn-run:hover:not(:disabled){background:#2d2a27}
        .btn-run:disabled{opacity:.4;cursor:not-allowed}
        .prog{display:none;background:#fff;border:1px solid #e2ddd8;border-radius:10px;padding:16px 18px;margin-bottom:12px}
        .prog.show{display:block}
        .prog-lbl{font-size:12px;font-weight:600;color:#6b6460;margin-bottom:7px}
        .prog-bg{background:#f0ede8;border-radius:99px;height:4px;overflow:hidden;margin-bottom:10px}
        .prog-bar{height:100%;background:#2563eb;border-radius:99px;transition:width .3s}
        .prog-steps{display:flex;flex-direction:column;gap:2px}
        .ps{font-size:11px;color:#a09890;display:flex;align-items:flex-start;gap:5px;font-family:monospace;line-height:1.5}
        .ps.active{color:#2563eb;font-weight:500}.ps.done{color:#16a34a}.ps.err{color:#dc2626}
        .res-top{display:flex;align-items:center;justify-content:space-between;margin-bottom:10px}
        .res-top h2{font-size:15px;font-weight:700}
        .btn-dl{background:#16a34a;color:#fff;border:none;border-radius:7px;padding:9px 18px;font-family:inherit;font-size:13px;font-weight:600;cursor:pointer}
        .btn-dl:hover{opacity:.85}
        .sum-grid{display:grid;grid-template-columns:repeat(3,1fr);gap:8px;margin-bottom:10px}
        .sb{background:#fff;border:1px solid #e2ddd8;border-radius:10px;padding:12px 14px}
        .sb-lbl{font-size:10px;font-weight:700;color:#a09890;text-transform:uppercase;letter-spacing:.4px;margin-bottom:4px}
        .sb-val{font-size:18px;font-weight:700;font-family:monospace}
        .sb-sub{font-size:11px;color:#a09890;margin-top:2px}
        .ai-note{background:#eff6ff;border:1px solid #bfdbfe;border-radius:8px;padding:9px 13px;font-size:12px;color:#1e40af;margin-bottom:10px;line-height:1.6}
        .ch-card{background:#fff;border:1px solid #e2ddd8;border-radius:10px;margin-bottom:8px;overflow:hidden}
        .ch-head{padding:9px 14px;background:#f5f4f0;border-bottom:1px solid #e2ddd8;display:flex;align-items:center;gap:8px}
        .ch-nm{font-size:13px;font-weight:600}
        .ch-tot{margin-left:auto;font-size:12px;font-weight:700;color:#2563eb;font-family:monospace}
        .tbl-w{overflow-x:auto}
        table{width:100%;border-collapse:collapse;font-size:12px}
        th{padding:7px 12px;background:#f5f4f0;border-bottom:1px solid #e2ddd8;color:#6b6460;font-size:11px;font-weight:600;text-align:right;white-space:nowrap}
        th:first-child{text-align:left}
        td{padding:6px 12px;border-bottom:1px solid #e2ddd8;font-family:monospace;text-align:right;white-space:nowrap}
        td:first-child{text-align:left;font-family:inherit;color:#6b6460;font-size:11px}
        tr:last-child td{border-bottom:none}
        tr.sub td{font-weight:700;background:#eff6ff}
        tr.grand td{font-weight:700;background:#1a1714;color:#fff}
        tr.grand td:first-child{font-family:inherit}
        @media(max-width:580px){.sum-grid{grid-template-columns:1fr}.form-row{flex-direction:column}}
      `}</style>

      <header>
        <div className="mark">부가</div>
        <h1>부가세 매출자료 정리</h1>
        <span className="sub">AI 채널 자동인식 · 엑셀 출력</span>
      </header>

      <div className="main">

        {/* STEP 1 */}
        <div className="card">
          <div className="card-head"><div className="sn">1</div><h2>기본 설정</h2></div>
          <div className="card-body">
            <div className="form-row">
              <div className="fi-f"><label>법인명 / 상호</label><input type="text" value={corpName} onChange={e=>setCorpName(e.target.value)} placeholder="예) ㈜디어시드"/></div>
              <div className="fi-f" style={{maxWidth:80}}><label>과세연도</label><input type="number" value={taxYear} onChange={e=>setTaxYear(e.target.value)} min="2020" max="2035"/></div>
              <div className="fi-f"><label>신고기간</label>
                <select value={taxPeriod} onChange={e=>setTaxPeriod(e.target.value)}>
                  <option value="1">1기 예정 (1~3월)</option>
                  <option value="2">1기 확정 (1~6월)</option>
                  <option value="3">2기 예정 (7~9월)</option>
                  <option value="4">2기 확정 (10~12월)</option>
                </select>
              </div>
            </div>
          </div>
        </div>

        {/* STEP 2 */}
        <div className="card">
          <div className="card-head">
            <div className="sn">2</div><h2>매출 자료 업로드</h2>
            <span className="hint">.xlsx · .xls · .csv · .jpg · .jpeg · .png</span>
          </div>
          <div className="card-body">
            <div
              className={`dropzone${dragOver?' over':''}`}
              onDragOver={e=>{e.preventDefault();setDragOver(true)}}
              onDragLeave={()=>setDragOver(false)}
              onDrop={e=>{e.preventDefault();setDragOver(false);addFiles(e.dataTransfer.files)}}
              onClick={()=>fileInputRef.current?.click()}
            >
              <input ref={fileInputRef} type="file" multiple accept=".xlsx,.xls,.csv,.jpg,.jpeg,.png" onChange={e=>addFiles(e.target.files)} style={{display:'none'}}/>
              <div className="dz-t">파일을 드래그하거나 클릭해서 업로드</div>
              <div className="dz-s">카카오 · 네이버 · 쿠팡 · 토스 등 <b>채널 구분 없이</b> 모두 넣어도 됩니다</div>
            </div>
            <div className="flist">
              {files.map(f => (
                <div key={f.id} className={`fr ${f.status==='processing'?'proc':f.status==='done'?'done':f.status==='error'?'err':''}`}>
                  <span style={{fontSize:12,flexShrink:0}}>{FILE_ICON[f.status]||'○'}</span>
                  {f.status==='processing' && <div className="spinner"/>}
                  <div className="fr-info">
                    <div className="fr-name">{f.name}</div>
                    <div className="fr-detail">{(f.file.size/1024).toFixed(0)} KB · {f.isImg?'이미지 (AI OCR)':'엑셀'}{f.errMsg?` · ${f.errMsg}`:''}</div>
                  </div>
                  <div className="fr-st">{FILE_LABEL[f.status]||''}</div>
                  <button className="rm" onClick={()=>removeFile(f.id)}>✕</button>
                </div>
              ))}
            </div>
          </div>
        </div>

        {/* STEP 3 */}
        <div className="card">
          <div className="card-head"><div className="sn">3</div><h2>AI 분석 및 집계 실행</h2></div>
          <div className="card-body" style={{padding:'12px 18px'}}>
            <button className="btn-run" disabled={running} onClick={runAll}>
              {running ? '분석 중...' : '⚡ 채널 자동 인식 → 집계 실행'}
            </button>
          </div>
        </div>

        {/* 진행 패널 */}
        <div className={`prog${progress.steps.length?` show`:''}`}>
          <div className="prog-lbl">{progress.label}</div>
          <div className="prog-bg"><div className="prog-bar" style={{width:`${progress.pct}%`}}/></div>
          <div className="prog-steps">
            {progress.steps.map((s,i) => (
              <div key={i} className={`ps ${s.st}`}>{s.st==='done'?'✓':s.st==='err'?'✗':'›'} {s.msg}</div>
            ))}
          </div>
        </div>

        {/* 결과 */}
        {result && (() => {
          const { channels, months, year, period, corp, aiLines } = result;
          const pl = PERIOD_LABEL[period];
          const gT = channels.reduce((s,ch)=>s+months.reduce((ss,m)=>ss+(ch.data[m]?.card||0)+(ch.data[m]?.cash||0)+(ch.data[m]?.other||0),0),0);
          const gC = channels.reduce((s,ch)=>s+months.reduce((ss,m)=>ss+(ch.data[m]?.card||0),0),0);
          const gH = channels.reduce((s,ch)=>s+months.reduce((ss,m)=>ss+(ch.data[m]?.cash||0),0),0);
          return (
            <>
              <div className="res-top">
                <h2>{corp} {year}년 {pl} ({months.map(MON).join('~')}) 매출자료 정리</h2>
                <button className="btn-dl" onClick={downloadExcel}>⬇ 엑셀 다운로드</button>
              </div>
              {aiLines.length > 0 && (
                <div className="ai-note"><strong>AI 인식 결과</strong><br/>{aiLines.join('\n')}</div>
              )}
              <div className="sum-grid">
                <div className="sb"><div className="sb-lbl">총 매출합계</div><div className="sb-val">{gT.toLocaleString()}</div><div className="sb-sub">공급가액 {Math.round(gT/1.1).toLocaleString()} / 부가세 {Math.round(gT/11).toLocaleString()}</div></div>
                <div className="sb"><div className="sb-lbl">카드 매출</div><div className="sb-val">{gC.toLocaleString()}</div><div className="sb-sub">{gT?(gC/gT*100).toFixed(1):0}%</div></div>
                <div className="sb"><div className="sb-lbl">현금영수증</div><div className="sb-val">{gH.toLocaleString()}</div><div className="sb-sub">{gT?(gH/gT*100).toFixed(1):0}%</div></div>
              </div>
              {channels.map(ch => {
                const chT = months.reduce((s,m)=>s+(ch.data[m]?.card||0)+(ch.data[m]?.cash||0)+(ch.data[m]?.other||0),0);
                const sv  = months.map(m=>(ch.data[m]?.card||0)+(ch.data[m]?.cash||0)+(ch.data[m]?.other||0));
                return (
                  <div key={ch.name} className="ch-card">
                    <div className="ch-head">
                      <span className="ch-nm">{ch.name}</span>
                      <span className="ch-tot">{chT.toLocaleString()}원</span>
                    </div>
                    <div className="tbl-w">
                      <table>
                        <thead><tr><th style={{textAlign:'left'}}>구분</th>{months.map(m=><th key={m}>{MON(m)}</th>)}<th>합계</th></tr></thead>
                        <tbody>
                          {[['카드','card'],['현금영수증','cash'],['기타','other']].map(([lbl,k]) => {
                            const vals = months.map(m=>ch.data[m]?.[k]||0);
                            const t    = vals.reduce((a,b)=>a+b,0);
                            if (!t && k!=='card') return null;
                            return <tr key={k}><td>{lbl}</td>{vals.map((v,i)=><td key={i}>{fmt(v)}</td>)}<td style={{fontWeight:600}}>{fmt(t)}</td></tr>;
                          })}
                          <tr className="sub"><td>소계</td>{sv.map((v,i)=><td key={i}>{fmt(v)}</td>)}<td>{fmt(sv.reduce((a,b)=>a+b,0))}</td></tr>
                        </tbody>
                      </table>
                    </div>
                  </div>
                );
              })}
              <div className="ch-card">
                <div className="ch-head"><span className="ch-nm" style={{fontSize:14}}>전체 합계</span></div>
                <div className="tbl-w">
                  <table>
                    <thead><tr><th style={{textAlign:'left'}}>구분</th>{months.map(m=><th key={m}>{MON(m)}</th>)}<th>합계</th></tr></thead>
                    <tbody>
                      {[['카드','card'],['현금영수증','cash'],['기타','other']].map(([lbl,k]) => {
                        const vals = months.map(m=>channels.reduce((s,ch)=>s+(ch.data[m]?.[k]||0),0));
                        return <tr key={k}><td>{lbl} 합계</td>{vals.map((v,i)=><td key={i}>{fmt(v)}</td>)}<td style={{fontWeight:600}}>{fmt(vals.reduce((a,b)=>a+b,0))}</td></tr>;
                      })}
                      {(() => {
                        const gv = months.map(m=>channels.reduce((s,ch)=>s+(ch.data[m]?.card||0)+(ch.data[m]?.cash||0)+(ch.data[m]?.other||0),0));
                        return <tr className="grand"><td>총 합계</td>{gv.map((v,i)=><td key={i}>{fmt(v)}</td>)}<td>{fmt(gv.reduce((a,b)=>a+b,0))}</td></tr>;
                      })()}
                    </tbody>
                  </table>
                </div>
              </div>
            </>
          );
        })()}
      </div>
    </>
  );
}
