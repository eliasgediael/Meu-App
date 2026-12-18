// HYROX do relógio (03/12/2026): o app HYROX separado no Garmin manda um resultado "hyrox" com os trechos
// (corrida/cardio). O app grava cada trecho como atividade livre ("Corrida 1", "Cardio 1"), confirma com "ack"
// para o app HYROX (não para o FORZA RUN) e não duplica quando o relógio reenvia.
const { carregarApp, espera, ok, semErro } = require('../harness/carregar.js');
const Contrato = require('../../src/relogio/garmin-contrato.js');

const enviados = [];
let aoReceber = null, aoMudarRelogios = null, reregistros = 0;
const ponte = {
  isNative: () => true,
  relogio: {
    ...Contrato,
    disponivel: () => true,
    estado: async () => ({ relogios: [{ id: 'x', nome: 'Relógio', modelo: 'Forerunner® 55', status: 'conectado' }] }),
    escolher: async () => ({}),
    enviar: async (m, app) => { enviados.push({ ...JSON.parse(JSON.stringify(m)), _app: app || 'forza' }); return { enviados: 1, resultados: [] }; },
    ouvir: (cb, cb2) => { aoReceber = cb; aoMudarRelogios = cb2; },
    atualizar: async () => { reregistros++; return { relogios: [{ id: 'x', nome: 'Relógio', modelo: 'Forerunner® 55', status: 'conectado' }] }; },
  },
};

const resultado = {
  schemaVersion: 2, kind: 'hyrox', resultId: 'hyrox_1791200000', workoutId: 'hyrox', source: 'garmin',
  startedAt: 1791200000, title: 'HYROX', distanceMeters: 2010, durationSec: 860,
  segments: [['r', 280, 1000, 158], ['c', 185, 0, 165], ['r', 292, 1010, 160], ['c', 103, 0, null]],
};

(async () => {
  // Contrato (puro).
  const reg = Contrato.registroHyroxDoResultado(resultado);
  ok(reg && reg.hyroxId === 'hyrox_garmin_hyrox_1791200000' && reg.trechos.length === 4, 'resultado HYROX vira 4 trechos');
  ok(reg.trechos.map(t => t.nome).join(',') === 'Corrida 1,Cardio 1,Corrida 2,Cardio 2', 'trechos numerados por tipo');
  ok(reg.trechos[0].tipo === 'corrida' && reg.trechos[0].km === 1 && reg.trechos[0].paceSeg === 280 && reg.trechos[0].fcMedia === 158,
    'corrida com km, ritmo e FC');
  ok(reg.trechos[1].tipo === 'cardio' && reg.trechos[1].km === null && reg.trechos[1].paceSeg === null, 'cardio sem distância');
  ok(reg.trechos[3].fcMedia === null, 'trecho sem FC fica null');
  ok(reg.trechos[1].inicio === 1791200000000 + 280000 && reg.trechos[3].fim === 1791200000000 + 860000, 'horário de cada trecho em sequência');
  ok(reg.seg === 860 && reg.km === 2.01, 'totais do treino');
  ok(Contrato.registroDoResultado(resultado) === null, 'HYROX não vira corrida comum');
  ok(Contrato.registroHyroxDoResultado({ ...resultado, segments: [] }) === null, 'sem trechos: inválido');
  ok(Contrato.registroHyroxDoResultado({ ...resultado, kind: 'strength' }) === null, 'outro tipo: não é HYROX');
  const comRota = Contrato.registroHyroxDoResultado({ ...resultado, segments: [['r', 280, 1000, 158, [-2358740, -4665760, 10, -5, 12, -4]], ['c', 100, 0, 150, [1, 2, 3, 4]]] });
  const tri = comRota.trechos[0].trilha;
  ok(tri && tri.length === 3 && tri[0][0] === -23.5874 && Math.abs(tri[2][0] - -23.58718) < 1e-9 && Math.abs(tri[2][1] - -46.65769) < 1e-9, 'trajeto da corrida decodificado (diferenças)');
  ok(comRota.trechos[1].trilha === null, 'cardio nunca tem trajeto');
  ok(Contrato.trilhaHyrox([1, 2, 3]) === null && Contrato.trilhaHyrox(['x', 1, 2, 3]) === null && Contrato.trilhaHyrox([99999999, 0, 0, 0]) === null, 'trajeto inválido ignorado');
  ok(reg.trechos[0].trilha === null, 'sem trajeto: null');

  // Dentro do app.
  const T = await carregarApp(['state', 'atividadesLivres', 'listarAtividades', 'listarAtividadesTela', 'nomeAtividadeLivre', 'excluirAtividadeLivre',
    'renderSaudeRelogioV2', 'relogioAtualizarAgora', 'frHistoricoAtividades', 'relogioRecuperarHyrox'],
    { antes: () => { globalThis.localStorage && globalThis.localStorage.setItem('hyroxRecuperados_2026_12_18', '1'); globalThis.NativeBridge = ponte; if (globalThis.window) globalThis.window.NativeBridge = ponte; } });
  const S = T.state;
  ok(typeof aoReceber === 'function', 'app ouve o relógio');
  S.equipamentos.tenis = [{ id: 't1', nome: 'Tênis', km: 100, ativo: true }];
  const corridasAntes = Object.keys(S.corridaProgress || {}).length;

  enviados.length = 0;
  aoReceber({ dados: { t: 'r', r: resultado }, app: 'hyrox' });
  await espera(400);
  const hx = T.atividadesLivres().filter(a => a.hyrox && a.hyrox.id === 'hyrox_garmin_hyrox_1791200000');
  ok(hx.length === 4, 'quatro atividades livres gravadas (' + hx.length + ')');
  const c1 = hx.find(a => a.titulo === 'Corrida 1'), k1 = hx.find(a => a.titulo === 'Cardio 1');
  ok(c1 && c1.tipo === 'corrida' && c1.distKm === 1 && c1.tempoSeg === 280 && c1.origem === 'garmin' && c1.fcMedia === 158, 'Corrida 1 gravada');
  ok(k1 && k1.tipo === 'cardio' && k1.distKm === null && k1.tempoSeg === 185 && k1.fcMedia === 165, 'Cardio 1 gravado');
  ok(T.nomeAtividadeLivre(c1) === 'Corrida 1' && T.nomeAtividadeLivre({ tipo: 'cardio' }) === 'Cardio', 'nome exibido');
  ok(Object.keys(S.corridaProgress || {}).length === corridasAntes, 'não marca treino do plano como feito');
  ok(S.equipamentos.tenis[0].km === 102 && c1.shoeCredit && c1.shoeCredit.km === 1 && !k1.shoeCredit, 'tênis ganha só os km das corridas');
  const lista = T.listarAtividades().filter(a => a.hyrox);
  ok(lista.length === 4 && lista[0].titulo === 'Cardio 2', 'aparecem no histórico, mais recente primeiro');
  const ack = enviados.find(m => m.t === 'ack');
  ok(ack && ack.ids[0] === resultado.resultId && ack._app === 'hyrox', 'confirma ao app HYROX depois de gravar');
  ok(!enviados.some(m => m.t === 'w'), 'não manda lista de treinos para o app HYROX');

  // Reenvio do relógio (sem ack recebido): não duplica, confirma de novo.
  enviados.length = 0;
  aoReceber({ dados: { t: 'r', r: resultado }, app: 'hyrox' });
  await espera(400);
  ok(T.atividadesLivres().filter(a => a.hyrox).length === 4 && S.equipamentos.tenis[0].km === 102, 'reenvio não duplica');
  ok(enviados.some(m => m.t === 'ack' && m._app === 'hyrox'), 'reenvio também recebe ack');

  // Telas: o HYROX aparece como um cartão só, no histórico e na tela Relógio Garmin, marcado como novo.
  const tela = T.listarAtividadesTela().filter(a => a.tipo === 'hyrox');
  ok(tela.length === 1 && tela[0].id === 'hyroxgrp:hyrox_garmin_hyrox_1791200000' && tela[0].hyroxGrupo.trechos === 4
    && tela[0].tempoSeg === 860 && tela[0].distKm === 2.01 && tela[0].hyroxGrupo.fcMedia > 150, 'HYROX vira um item só na lista da tela');
  ok(!T.listarAtividadesTela().some(a => a.hyrox), 'nenhum trecho solto na lista da tela');
  const hist = T.frHistoricoAtividades();
  ok((hist.match(/data-ativ="hyroxgrp:/g) || []).length === 1 && !/data-ativ="hyrox:/.test(hist) && hist.includes('Trechos'), 'histórico: um cartão HYROX com o número de trechos');
  let rel = T.renderSaudeRelogioV2();
  ok(rel.includes('data-relativ="hyroxgrp:hyrox_garmin_hyrox_1791200000"') && rel.includes('<em>novo</em>') && rel.includes('4 trechos'), 'Relógio Garmin: HYROX recebido aparece como novo');
  await T.relogioAtualizarAgora();
  rel = T.renderSaudeRelogioV2();
  ok(reregistros === 1 && rel.includes('Verificado às'), 'Atualizar registra o relógio de novo e mostra a hora');

  // Desconectar e escolher de novo: a tela Relógio Garmin se refaz quando o Garmin Connect devolve a lista.
  const renderOriginal = globalThis.render;
  let renders = 0;
  globalThis.render = () => { renders++; };
  S.tab = 'saudeRelogio'; S.modalOpen = false;
  aoMudarRelogios({ relogios: [] });
  await espera(1700);
  ok(/Escolher relógio/.test(T.renderSaudeRelogioV2()), 'sem relógio: tela mostra Escolher relógio');
  renders = 0;
  aoMudarRelogios({ relogios: [{ id: 'x', nome: 'Forerunner 55', modelo: 'Forerunner® 55', status: 'conectado' }], ultimaURL: { em: Date.now(), qtd: 1 } });
  await espera(1700);
  let tela2 = T.renderSaudeRelogioV2();
  ok(renders > 0 && /Forerunner 55 · conectado/.test(tela2) && /btnRelogioAtualizar/.test(tela2), 'relógio escolhido: a tela se refaz sozinha');
  ok(/Garmin Connect respondeu em .* com 1 relógio/.test(tela2), 'linha de diagnóstico do Garmin Connect');
  renders = 0;
  aoMudarRelogios({ relogios: [{ id: 'x', nome: 'Forerunner 55', modelo: 'Forerunner® 55', status: 'conectado' }], ultimaURL: { em: Date.now(), qtd: 0 } });
  await espera(100);
  ok(renders > 0 && /com 0 relógios/.test(T.renderSaudeRelogioV2()), 'mesma lista com diagnóstico novo também redesenha');
  globalThis.render = renderOriginal;
  S.tab = 'progresso';

  // Mensagem do app HYROX que não é treino HYROX: ignorada, sem ack.
  enviados.length = 0;
  aoReceber({ dados: { t: 'pedir' }, app: 'hyrox' });
  aoReceber({ dados: { t: 'r', r: { resultId: 'x_1', workoutId: 'Seg 05/10', distanceMeters: 5000, durationSec: 1500 } }, app: 'hyrox' });
  await espera(400);
  ok(enviados.length === 0, 'app HYROX não pede treinos nem grava corrida comum');

  // Excluir uma corrida do HYROX devolve os km do tênis.
  await T.excluirAtividadeLivre(c1.id);
  ok(S.equipamentos.tenis[0].km === 101 && T.atividadesLivres().filter(a => a.hyrox).length === 3, 'excluir trecho devolve km do tênis');

  // One-time recovery of the HYROX workouts read from the watch's .FIT files (10/12 to 17/12/2026).
  localStorage.removeItem('hyroxRecuperados_2026_12_18');
  const antesRec = T.atividadesLivres().filter(a => a.hyrox).length;
  await T.relogioRecuperarHyrox();
  const grupos = new Set(T.atividadesLivres().filter(a => a.hyrox).map(a => a.hyrox.id));
  ok(T.atividadesLivres().filter(a => a.hyrox).length === antesRec + 17 && grupos.size === 6, 'recupera 5 treinos HYROX (17 trechos)');
  ok(localStorage.getItem('hyroxRecuperados_2026_12_18') === '1', 'recuperação marcada como feita');
  const t17 = T.atividadesLivres().filter(a => a.hyrox && a.hyrox.id === 'hyrox_garmin_hyrox_1797548921');
  ok(t17.length === 5 && t17.some(a => a.titulo === 'Corrida 2' && a.distKm === 1.088), 'treino de 17/12 com 5 trechos');
  localStorage.removeItem('hyroxRecuperados_2026_12_18');
  await T.relogioRecuperarHyrox();
  ok(T.atividadesLivres().filter(a => a.hyrox).length === antesRec + 17, 'rodar de novo não duplica');

  semErro();
  process.exit();
})();
