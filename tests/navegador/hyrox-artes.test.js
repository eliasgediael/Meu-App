// HYROX do relógio: tocar num trecho abre o treino inteiro, e as artes de compartilhar (Lista, Anel, Recibo,
// Trajetos e um Mapa por corrida com trajeto) saem como PNG transparente (menos o Mapa, que tem fundo de rua).
// ARTES_DIR=<pasta> grava os PNG para conferir a olho.
const fs = require('fs'), path = require('path');
const { abrirApp, ok } = require('../harness/navegador');

(async () => {
  const app = await abrirApp();
  if (!app || app.indisponivel) { console.log('SKIP hyrox-artes: ' + (app?.indisponivel || 'navegador indisponível')); return; }
  const { page } = app;
  try {
    const r = await page.evaluate(async () => {
      // Treino FICTÍCIO de teste: 4 corridas (~1 km em volta, 1 ponto a cada 5 s) e 4 cardios.
      const volta = (k) => { const v = []; let la = -2358740 + k * 300, lo = -4665760 + k * 900;
        for (let i = 0; i < 56; i++) { const a = i / 56 * 2 * Math.PI, nla = Math.round(-2358740 + k * 300 + 120 * Math.sin(a) * (1 + 0.3 * Math.sin(3 * a))), nlo = Math.round(-4665760 + k * 900 + 160 * Math.cos(a));
          if (!i) v.push(nla, nlo); else v.push(nla - la, nlo - lo); la = nla; lo = nlo; } return v; };
      // (No navegador não há ponte do relógio: grava os trechos como relogioImportarHyrox faria.)
      const decod = (v) => { const o = []; let la = 0, lo = 0; for (let i = 0; i < v.length; i += 2) { la = i ? la + v[i] : v[i]; lo = i ? lo + v[i + 1] : v[i + 1]; o.push([la / 1e5, lo / 1e5]); } return o; };
      const segs = [['r', 280, 1.00, 158, volta(0)], ['c', 185, null, 165], ['r', 292, 1.01, 160, volta(1)], ['c', 155, null, 168],
        ['r', 286, 1.00, 161, volta(2)], ['c', 240, null, 170], ['r', 295, 1.01, 163, volta(3)], ['c', 197, null, 172]];
      let nr = 0, nc = 0, t0 = new Date('2026-12-03T07:00:00').getTime();
      for (let i = 0; i < segs.length; i++) { const [k, seg, km, fc, v] = segs[i]; const corrida = k === 'r';
        await registrarAtividadeLivre({ id: 'hyrox:hx_teste:' + (i + 1), tipo: corrida ? 'corrida' : 'cardio', origem: 'garmin', titulo: corrida ? 'Corrida ' + (++nr) : 'Cardio ' + (++nc),
          data: '2026-12-03', inicio: t0, fim: t0 + seg * 1000, distKm: km, tempoSeg: seg, paceSeg: km ? seg / km : null, fcMedia: fc,
          ...(v ? { trilha: decod(v) } : {}), hyrox: { id: 'hx_teste', ordem: i + 1, total: segs.length } }); t0 += seg * 1000; }
      const tr = atividadesLivres().filter(a => a.hyrox);
      const caixa = (cv) => { const d = cv.getContext('2d').getImageData(0, 0, cv.width, cv.height).data; let opaco = 0;
        for (let i = 3; i < d.length; i += 4) if (d[i] > 0) opaco++; return { opaco: opaco / (cv.width * cv.height), canto: d[3] }; };
      const hyroxId = tr[0].hyrox.id, saida = {}, png = {};
      for (const [tinta, formato] of [['claro', 'story'], ['claro', 'quadrado'], ['escuro', 'story']]) {
        ARTE_TINTA = tinta === 'escuro' ? '#111111' : '#FFFFFF';
        for (const a of artesHyrox(hyroxId)({ tinta })) {
          const cv = await a.gerar(formato); const k = tinta + '-' + formato + '-' + a.nome;
          if (!cv) { saida[k] = null; continue; }
          saida[k] = caixa(cv); png[k] = cv.toDataURL('image/png');
        }
      }
      ARTE_TINTA = '#FFFFFF';
      abrirResumoAtividade(tr[0].id);
      await new Promise(r => setTimeout(r, 200));
      const sheet = document.querySelector('.sheet');
      return { n: tr.length, comTrilha: tr.filter(a => a.trilha && a.trilha.length > 10).length, saida, png,
        sheet: sheet ? sheet.innerText : '', temShare: !!document.querySelector('[data-hyroxshare]') };
    });
    if (process.env.ARTES_DIR) for (const [k, u] of Object.entries(r.png)) fs.writeFileSync(path.join(process.env.ARTES_DIR, k.replace(/[^\w-]+/g, '_') + '.png'), Buffer.from(u.split(',')[1], 'base64'));
    const nomes = Object.keys(r.saida);
    ok(r.n === 8 && r.comTrilha === 4, `8 trechos, 4 corridas com trajeto (${r.n}/${r.comTrilha})`);
    for (const n of ['Lista', 'Anel', 'Recibo', 'Trajetos']) {
      const c = r.saida['claro-story-' + n], q = r.saida['claro-quadrado-' + n], e = r.saida['escuro-story-' + n];
      ok(c && q && e && [c, q, e].every(x => x.canto === 0 && x.opaco > 0.005 && x.opaco < 0.2), `${n}: PNG transparente em story, quadrado e texto escuro`);
    }
    ok(nomes.filter(k => k.startsWith('claro-story-Mapa')).length === 4, 'oferece um Mapa por corrida com trajeto');
    ok(!nomes.some(k => k.startsWith('escuro-') && k.includes('Mapa')), 'texto escuro: sem Mapa (fundo de rua)');
    ok(/HYROX/.test(r.sheet) && /Corrida 1/.test(r.sheet) && /Cardio 4/.test(r.sheet) && r.temShare, 'tocar no trecho abre o HYROX com todos os trechos e Compartilhar');
    ok(!/sem detalhes/i.test(r.sheet), 'não cai em "Atividade sem detalhes"');
    ok(app.erros.length === 0, 'hyrox-artes: sem erros de execução ' + app.erros.join(' | '));
  } finally { await app.fechar(); }
})().catch(e => { console.error('FAIL ' + e.stack); process.exitCode = 1; });
