import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
// Logo oficial da Vivo embutido no bundle (data URI em tempo de build → 100% offline,
// incluído por padrão em todo projeto novo e em todas as exportações PNG/SVG/PDF).
import defaultLogoDataUri from '../assets/logo-vivo.svg?inline';
// Persistência na nuvem — mesmo padrão das abas TA/Clientes: banco Firestore (dbRede)
// com espelho em localStorage e fallback local quando a nuvem está indisponível.
import { doc, getDoc, setDoc } from 'firebase/firestore';
import { dbRede, handleFirestoreError, OperationType } from '../lib/firebase';
import ConfirmDialog from './ConfirmDialog';

/**
 * ==========================================================================
 * MAPA DE TOPOLOGIA DE REDE — gerador automático de diagrama (SVG vetorial)
 * ==========================================================================
 * Cadeias de equipamentos de transmissão (lilás) conectam roteadores/switches
 * (verde) nas extremidades; caixas de informação ficam no espaço central,
 * como no diagrama de referência (estilo Vivo/BORACEIA).
 *
 * LAYOUT — visão geral do algoritmo (detalhes em computeLayout):
 *   1. Mede textos com Canvas 2D (measureText) e dimensiona os nós em grade
 *      uniforme (maior largura/altura de texto do projeto).
 *   2. Cada rota vira uma "banda": a cadeia é quebrada em fileiras quando
 *      excede a LARGURA-ALVO (1500px), sempre lidas da esquerda para a
 *      direita; o "retorno" para a fileira seguinte usa um cotovelo
 *      ortogonal no canal (gutter) à direita do conteúdo — nunca cruza nós.
 *   3. A caixa de informação fica na lacuna entre a 1ª e a 2ª fileira (ou
 *      logo abaixo da única); a lacuna é ESTICADA para caber a caixa, então
 *      nada se sobrepõe, qualquer que seja a quantidade de equipamentos.
 *   4. Roteadores ficam em COLUNAS nas laterais (esquerda = origem, direita =
 *      destino), empilhados por proximidade vertical; ligados aos nós de
 *      ponta da cadeia por linha reta (seta opcional no último link).
 *   5. O canvas cresce dinamicamente (largura/altura) com margem ~60px:
 *      nada é cortado, de 1 a N equipamentos.
 * ==========================================================================
 */

/* ========================= TIPOS ========================= */

interface TranspEquip {
  site: string;
  fabricante: string;
  obs: string;
}

interface InfoBox {
  enabled: boolean;
  titulo: string;
  desc: string;
  detalhes: string;
}

interface Rota {
  id: string;
  nome: string;
  origem: string;
  destino: string;
  origemId?: string;
  destinoId?: string;
  equipamentos: TranspEquip[];
  setaUltimoLink: boolean;
  caixa: InfoBox;
}

interface RouterItem {
  id: string;
  nome: string;
}

interface Projeto {
  titulo: string;
  routers: RouterItem[];
  rotas: Rota[];
}

interface ArchivedProjeto {
  projeto: Projeto;
  motivo: string;
  arquivadoEm: string;
}

interface Props {
  showToast: (message: string, type?: 'success' | 'error' | 'info' | 'warning') => void;
  localMode?: boolean;
}

/* ========================= CONSTANTES DE LAYOUT ========================= */

const MARGIN = 60;            // margem interna padrão do mapa
const NODE_WRAP_CHARS = 14;   // quebra de nome do site por palavras
const NODE_MIN_W = 108;       // largura mínima do nó
const NODE_MAX_W = 190;       // largura máxima do nó
const COL_GAP = 26;           // espaço horizontal entre nós
const ROW_GAP_BASE = 115;     // espaço vertical entre fileiras (cresce p/ caixa)
const BAND_GAP = 110;         // espaço entre rotas (bandas)
const TITLE_H = 120;          // área do logo + título
const TARGET_ROW_W = 1500;    // largura-alvo da fileira antes de quebrar
const BOX_TEXT_MAX = 500;     // largura de wrap do texto das caixas (medição E pintura)
const ROUTER_COL_PAD = 46;    // folga da coluna de roteadores (abre corredor p/ retorno limpo)
const NODE_PAD_X = 34;        // respiro horizontal interno do nó lilás
const NODE_TEXT_MAX = NODE_MAX_W - NODE_PAD_X; // texto nunca passa da borda do nó
const ROUTER_MAX_W = 330;     // largura máxima do roteador
const ROUTER_PAD_X = 46;
const ROUTER_TEXT_MAX = ROUTER_MAX_W - ROUTER_PAD_X;
const LOGO_X = MARGIN - 20;   // posição/tamanho do logotipo no canto superior esquerdo
const LOGO_W = 186;
const TITLE_FONT = '700 26px Arial';
const TITLE_MAX_W = 1600;     // título maior que isso recebe "…" (texto completo no tooltip)
const TITLE_LOGO_GAP = 24;    // folga entre o logotipo e o título centralizado
const MAX_BOX_LINES = 60;     // limite de linhas por bloco da caixa de informação

// Fontes do Canvas 2D — ordem do shorthand: style weight size family
const NODE_FONT = '700 13px Arial';
const NODE_FONT2 = '400 12px Arial';
const NODE_FONT3 = 'italic 600 11px Arial';
const ROUTER_FONT = '700 16px Arial';
const BOX_FONT_TITLE = 'italic 700 13.5px Arial';
const BOX_FONT_DESC = 'italic 600 12.5px Arial';
const BOX_FONT_DET = '700 12px Arial';

const LINK_COLOR = '#223047';
const ROUTE_COLORS = [
  '#223047', // ardósia escuro (clássico)
  '#0f5ea8', // azul técnico
  '#0f766e', // verde-petróleo
  '#7c3aed', // violeta escuro
  '#b45309', // âmbar escuro
  '#be123c', // carmim escuro
];
const LILAC_FILL = 'url(#topoLilac)';
const LILAC_EDGE = '#3a2c55';
const GREEN_FILL = 'url(#topoGreen)';
const GREEN_EDGE = '#27401d';

/* ========================= ESTADO INICIAL / EXEMPLO ========================= */

const uid = () => Math.random().toString(36).slice(2, 9);

const emptyCaixa = (): InfoBox => ({ enabled: true, titulo: '', desc: '', detalhes: '' });

const equipamentoVazio = (): TranspEquip => ({ site: '', fabricante: '', obs: '' });

const novaRota = (): Rota => ({
  id: uid(),
  nome: '',
  origem: '',
  destino: '',
  equipamentos: [equipamentoVazio()],
  setaUltimoLink: false,
  caixa: emptyCaixa(),
});

const projetoVazio = (): Projeto => ({
  titulo: '',
  routers: [{ id: uid(), nome: '' }],
  rotas: [],
});

/** Exemplo conforme a imagem de referência — diagnostico BORACEIA. */
export const exemploBORACEIA = (): Projeto => ({
  titulo: 'I-BR-SP-SST-S2B-HL4-01  BORACEIA',
  routers: [
    { id: uid(), nome: 'I-BR-SP-SST-S2B-HL4-01' },
    { id: uid(), nome: 'I-BR-SP-SJC-HUM-HL3-01' },
    { id: uid(), nome: 'I-BR-SP-SJC-HUM-HL3-02' },
  ],
  rotas: [
    {
      id: uid(),
      nome: 'MRES.BC - SJC.RH GBE100 - 0001',
      origem: 'I-BR-SP-SST-S2B-HL4-01',
      destino: 'I-BR-SP-SJC-HUM-HL3-01',
      setaUltimoLink: true,
      equipamentos: [
        { site: 'MRES.BC', fabricante: 'padtec', obs: '' },
        { site: 'MRES.BU', fabricante: 'padtec', obs: '' },
        { site: 'MRES.PJ', fabricante: 'padtec', obs: '' },
        { site: 'MRES.PB', fabricante: 'padtec', obs: '' },
        { site: 'MRES.BO', fabricante: 'padtec', obs: '' },
        { site: 'MRES.MR', fabricante: 'padtec', obs: '' },
        { site: 'SST.TQ', fabricante: 'padtec', obs: '' },
        { site: 'SST.GU', fabricante: 'padtec', obs: '' },
        { site: 'SST.BA', fabricante: 'padtec', obs: '' },
        { site: 'SST.AC', fabricante: 'padtec', obs: '' },
        { site: 'JRAG.JR', fabricante: 'padtec', obs: '' },
        { site: 'CGT.AA', fabricante: '0003', obs: '' },
        { site: 'CGT.AA', fabricante: '1000', obs: '' },
        { site: 'SJC.RH', fabricante: '1000', obs: '' },
        { site: 'SJC.RH', fabricante: '1002', obs: '' },
      ],
      caixa: {
        enabled: true,
        titulo: 'MRES.BC - SJC.RH GBE100 - 0001',
        desc: 'I-BR-SP-SJC-HUM-HL3-01 - 1/1/c31/1----I-BR-SP-SST-S2B-HL4-01  100GE0/7/0',
        detalhes:
          'MRES.BC :OTN OSN9800-M24(HUA) 1001 - Canais - T.TX//2630/ [003-003] /01\n' +
          '- V5T404 HUA(V5T404) //0001 - p.1 T - ATIVO\n' +
          'SJC.RH :OTN OSN-9800U32(HUA)1 1002 - Canais - 3A.IPTV/2A/ [003-003]\n' +
          '/00 - T404 HUA(T404) //0017 - p.1 T - ATIVO',
      },
    },
    {
      id: uid(),
      nome: 'MRES.BC - SJC.RH GBE100 - 0002',
      origem: 'I-BR-SP-SST-S2B-HL4-01',
      destino: 'I-BR-SP-SJC-HUM-HL3-02',
      setaUltimoLink: true,
      equipamentos: [
        { site: 'MRES.BC', fabricante: '1001', obs: '' },
        { site: 'MRES.BC', fabricante: 'padtec', obs: '' },
        { site: 'BERT.PB', fabricante: 'padtec', obs: '' },
        { site: 'BERT.PG', fabricante: 'padtec', obs: '' },
        { site: 'BERT.BT', fabricante: 'huawei', obs: 'padtecAlien' },
        { site: 'MCZ.JP', fabricante: 'huawei', obs: '' },
        { site: 'SPO.BC', fabricante: 'huawei', obs: '' },
        { site: 'SPO.PE', fabricante: 'huawei', obs: '' },
        { site: 'AUJ.AJ', fabricante: 'huawei', obs: '' },
        { site: 'SJC.RH', fabricante: '1000', obs: '' },
        { site: 'SJC.RH', fabricante: '1002', obs: '' },
      ],
      caixa: {
        enabled: true,
        titulo: 'MRES.BC - SJC.RH GBE100 - 0002',
        desc: 'I-BR-SP-SJC-HUM-HL3-02 - 1/1/c31/1 <---> I-BR-SP-SST-S2B-HL4-01  100GE0/8/0',
        detalhes:
          'MRES.BC :OTN OSN9800-M24(HUA) 1001 - Canais - T.TX//2630/ [003-003] /01\n' +
          '- V5T404 HUA(V5T404) //0012 - p.1 T - ATIVO\n' +
          'SJC.RH :OTN OSN-9800U32(HUA)1 1002 - Canais - 3A.IPTV/2A/ [003-003]\n' +
          '/00 - T404 HUA(T404) //0017 - p.1 T - ATIVO',
      },
    },
  ],
});

/* ========================= MEDIÇÃO DE TEXTO (Canvas 2D) ========================= */

let _measureCtx: CanvasRenderingContext2D | null = null;
function mCtx(): CanvasRenderingContext2D {
  if (!_measureCtx) {
    _measureCtx = document.createElement('canvas').getContext('2d');
  }
  return _measureCtx!;
}
const mw = (t: string, font: string) => {
  if (!t) return 0;
  const c = mCtx();
  c.font = font;
  return c.measureText(t).width;
};

const ELLIPSIS = '…';

/** Corta o texto com "…" para caber em `maxPx` (medição real em pixels). */
function fitText(t: string, font: string, maxPx: number): string {
  const s = String(t ?? '');
  if (!s || mw(s, font) <= maxPx) return s;
  let lo = 0;
  let hi = s.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (mw(s.slice(0, mid).trimEnd() + ELLIPSIS, font) <= maxPx) lo = mid;
    else hi = mid - 1;
  }
  return s.slice(0, lo).trimEnd() + ELLIPSIS;
}

/** Divide uma "palavra" mais larga que `maxPx`, preferindo cortar após - . _ / : */
function splitLongWord(w: string, font: string, maxPx: number): string[] {
  const parts: string[] = [];
  let rest = w;
  while (rest && mw(rest, font) > maxPx) {
    let n = 1;
    while (n < rest.length && mw(rest.slice(0, n + 1), font) <= maxPx) n++;
    const sub = rest.slice(0, n);
    const cut = Math.max(
      sub.lastIndexOf('-'), sub.lastIndexOf('.'), sub.lastIndexOf('_'),
      sub.lastIndexOf('/'), sub.lastIndexOf(':')
    );
    if (cut >= Math.floor(n / 2)) n = cut + 1;
    parts.push(rest.slice(0, n));
    rest = rest.slice(n);
  }
  if (rest) parts.push(rest);
  return parts;
}

/** Quebra uma linha por pixels; palavras maiores que a largura são divididas. */
function wrapPx(text: string, font: string, maxPx: number): string[] {
  const out: string[] = [];
  let cur = '';
  for (const w of String(text ?? '').split(' ')) {
    if (mw(w, font) > maxPx) {
      if (cur) { out.push(cur); cur = ''; }
      const pieces = splitLongWord(w, font, maxPx);
      out.push(...pieces.slice(0, -1));
      cur = pieces[pieces.length - 1] ?? '';
      continue;
    }
    const cand = cur ? `${cur} ${w}` : w;
    if (cur && mw(cand, font) > maxPx) {
      out.push(cur);
      cur = w;
    } else {
      cur = cand;
    }
  }
  out.push(cur);
  return out;
}

/** Limita a `maxLines`; se sobrar texto, a última linha termina em "…". */
function limitLines(lines: string[], maxLines: number, font?: string, maxPx?: number): string[] {
  if (lines.length <= maxLines) return lines;
  const out = lines.slice(0, maxLines);
  let last = out[maxLines - 1];
  if (font && maxPx) {
    while (last && mw(last + ELLIPSIS, font) > maxPx) last = last.slice(0, -1);
  }
  out[maxLines - 1] = last.trimEnd() + ELLIPSIS;
  return out;
}

/**
 * Quebra por palavras até `max` caracteres por linha (nomes curtos dos nós) e,
 * quando `font`/`maxPx` são informados, garante que NENHUMA linha ultrapasse a
 * largura do nó (palavras longas são divididas; excedente vira "…").
 */
function wrapText(t: string, max: number, maxLines = 3, font?: string, maxPx?: number): string[] {
  const words = String(t || '').trim().split(/\s+/).filter(Boolean);
  let lines: string[] = [];
  let cur = '';
  for (const w of words) {
    const cand = cur ? `${cur} ${w}` : w;
    if (cand.length > max && cur) {
      lines.push(cur);
      cur = w;
    } else {
      cur = cand;
    }
  }
  if (cur) lines.push(cur);
  if (font && maxPx) lines = lines.flatMap((l) => (mw(l, font) > maxPx ? wrapPx(l, font, maxPx) : [l]));
  return lines.length ? limitLines(lines, maxLines, font, maxPx) : [''];
}

/** Quebra um bloco multilinha preservando Enter; linhas longas paginam por pixels. */
function wrapBlock(t: string, font: string, maxPx: number): string[] {
  const out = String(t || '').split('\n').flatMap((raw) => wrapPx(raw, font, maxPx));
  return limitLines(out, MAX_BOX_LINES, font, maxPx);
}

/* ========================= GEOMETRIAS ========================= */

interface NodeGeo {
  lines1: string[];   // site (1-3 linhas)
  line2?: string;     // fabricante/tipo/ID
  line3?: string;     // observação opcional (3ª linha)
  fullLabel: string;  // texto completo p/ tooltip (<title>)
  w: number;
  h: number;
}

interface RouterGeo {
  lines1: string[];
  w: number;
  h: number;
}

interface NodePos extends NodeGeo {
  x: number;
  y: number;
  rowIdx: number;
}

interface BoxPaint {
  x: number;
  y: number;
  w: number;
  h: number;
  info: InfoBox;
  titleL: string[];
  descL: string[];
  detL: string[];
  descY0: number;  // offset do 1º baseline da descrição (relativo ao topo da caixa)
  sepY: number;    // offset da linha tracejada
  detY0: number;   // offset do 1º baseline dos detalhes
}

interface RouterPos {
  id: string;
  nome: string;
  x: number;
  y: number;
  w: number;
  h: number;
  lines1: string[];
  side: 'left' | 'right';
}

/** Verifica se o equipamento tem ao menos um campo preenchido. */
const equipTemConteudo = (eq: TranspEquip): boolean =>
  Boolean(eq.site.trim() || eq.fabricante.trim() || eq.obs.trim());

/** geometria de um nó lilás (linhas medidas em px; nunca vaza da borda) */
function nodeGeometry(eq: TranspEquip): NodeGeo {
  const siteTrim = (eq.site || '').trim();
  const fabTrim = (eq.fabricante || '').trim();
  const obsTrim = (eq.obs || '').trim();
  const lines1 = siteTrim ? wrapText(siteTrim, NODE_WRAP_CHARS, 3, NODE_FONT, NODE_TEXT_MAX) : [];
  const line2 = fabTrim ? fitText(fabTrim, NODE_FONT2, NODE_TEXT_MAX) : undefined;
  const line3 = obsTrim ? fitText(obsTrim, NODE_FONT3, NODE_TEXT_MAX) : undefined;
  const fullLabel = [siteTrim, fabTrim, obsTrim].filter(Boolean).join(' — ');
  let w = 0;
  for (const l of lines1) w = Math.max(w, mw(l, NODE_FONT));
  if (line2) w = Math.max(w, mw(line2, NODE_FONT2));
  if (line3) w = Math.max(w, mw(line3, NODE_FONT3));
  return {
    lines1,
    line2,
    line3,
    fullLabel,
    w: Math.min(Math.max(w + NODE_PAD_X, NODE_MIN_W), NODE_MAX_W),
    h: 0,
  };
}

/** geometria de um roteador verde (quebra e elipse em px; nunca vaza da pílula) */
function routerGeometry(nome: string): RouterGeo {
  const lines1 = wrapText(nome, 24, 3, ROUTER_FONT, ROUTER_TEXT_MAX);
  let w = 0;
  for (const l of lines1) w = Math.max(w, mw(l, ROUTER_FONT));
  return {
    lines1,
    w: Math.min(Math.max(w + ROUTER_PAD_X, 205), ROUTER_MAX_W),
    h: 26 + lines1.length * 20,
  };
}

/**
 * Medição completa da caixa de informação — a MESMA fórmula é usada no layout
 * (para reservar a lacuna) e na pintura (SVG), garantindo alturas idênticas e
 * respiro simétrico acima e abaixo da linha tracejada.
 */
function measureInfoBox(c: InfoBox): Omit<BoxPaint, 'x' | 'y'> {
  const titleL = wrapText(c.titulo || ' ', 70, 2, BOX_FONT_TITLE, BOX_TEXT_MAX);
  const descL = wrapBlock(c.desc, BOX_FONT_DESC, BOX_TEXT_MAX);
  const detL = wrapBlock(c.detalhes, BOX_FONT_DET, BOX_TEXT_MAX);
  let w = 0;
  for (const l of titleL) w = Math.max(w, mw(l, BOX_FONT_TITLE));
  for (const l of descL) w = Math.max(w, mw(l, BOX_FONT_DESC));
  for (const l of detL) w = Math.max(w, mw(l, BOX_FONT_DET));
  const titleY0 = 28;
  const descY0 = titleY0 + titleL.length * 19 + 4;
  // ~11 px de respiro abaixo da última linha de descrição e ~12 px abaixo da linha tracejada
  const sepY = descY0 + Math.max(descL.length - 1, 0) * 16 + 14;
  const detY0 = sepY + 22;
  const h = detY0 + Math.max(detL.length, 1) * 15.5 + 14;
  return { w: Math.max(w + 84, 440), h, info: c, titleL, descL, detL, descY0, sepY, detY0 };
}

/**
 * Normaliza um projeto carregado/importado, vinculando origemId/destinoId aos
 * roteadores existentes e limpando referências órfãs (roteadores já removidos).
 */
function normalizeProject(raw: Partial<Projeto>): Projeto {
  const routers: RouterItem[] = Array.isArray(raw.routers)
    ? raw.routers.map((r) => ({
        id: typeof r?.id === 'string' && r.id ? r.id : uid(),
        nome: typeof r?.nome === 'string' ? r.nome : '',
      }))
    : [{ id: uid(), nome: '' }];

  const byId = new Map(routers.map((r) => [r.id, r]));
  const findRouter = (id?: string, nome?: string): RouterItem | undefined => {
    if (id && byId.has(id)) return byId.get(id);
    const trimmed = String(nome ?? '').trim();
    if (!trimmed) return undefined;
    return routers.find((r) => r.nome.trim() === trimmed);
  };

  const rotas: Rota[] = Array.isArray(raw.rotas)
    ? raw.rotas.map((r) => {
        const orig = findRouter(r?.origemId, r?.origem);
        const dest = findRouter(r?.destinoId, r?.destino);
        return {
          id: typeof r?.id === 'string' && r.id ? r.id : uid(),
          nome: typeof r?.nome === 'string' ? r.nome : '',
          origem: orig ? orig.nome : '',
          destino: dest ? dest.nome : '',
          origemId: orig?.id,
          destinoId: dest?.id,
          equipamentos:
            Array.isArray(r?.equipamentos) && r.equipamentos.length
              ? r.equipamentos.map((e) => ({
                  site: typeof e?.site === 'string' ? e.site : '',
                  fabricante: typeof e?.fabricante === 'string' ? e.fabricante : '',
                  obs: typeof e?.obs === 'string' ? e.obs : '',
                }))
              : [equipamentoVazio()],
          setaUltimoLink: Boolean(r?.setaUltimoLink),
          caixa: {
            enabled: r?.caixa ? Boolean(r.caixa.enabled) : true,
            titulo: typeof r?.caixa?.titulo === 'string' ? r.caixa.titulo : '',
            desc: typeof r?.caixa?.desc === 'string' ? r.caixa.desc : '',
            detalhes: typeof r?.caixa?.detalhes === 'string' ? r.caixa.detalhes : '',
          },
        };
      })
    : [];

  return {
    titulo: typeof raw.titulo === 'string' ? raw.titulo : '',
    routers,
    rotas,
  };
}

/** Resolve o roteador válido de uma extremidade da rota (nunca retorna roteador excluído). */
function resolveRouteRouter(
  routers: RouterItem[],
  id: string | undefined,
  nome: string
): RouterItem | null {
  if (id) {
    const byId = routers.find((r) => r.id === id);
    if (byId && byId.nome.trim()) return byId;
  }
  const trimmed = (nome || '').trim();
  if (!trimmed) return null;
  const byName = routers.find((r) => r.nome.trim() === trimmed);
  return byName && byName.nome.trim() ? byName : null;
}

/* ========================= LAYOUT ========================= */

interface Band {
  rotaId: string;
  rotaNome: string;
  colorIdx: number;
  color: string;
  seq: NodePos[];        // cadeia completa em ordem (coords absolutas)
  box: BoxPaint | null;  // caixa de informação (coords absolutas)
  top: number;
  bottom: number;
}

interface Layout {
  W: number;
  H: number;
  title: string;
  titleLines: string[];
  titleX: number;
  titleY0: number;
  bands: Band[];
  nodeLinks: Array<{ pts: Array<[number, number]>; color: string }>;   // polilinhas nó→nó
  routerLinks: Array<{ x1: number; y1: number; x2: number; y2: number; arrow: boolean; color: string; colorIdx: number }>;
  routers: RouterPos[];
  summary: string;
  empty: boolean;
}

/**
 * ALGORITMO DE LAYOUT (função pura → memoizável):
 *  A) geometria global dos nós lilás (grade uniforme = maior largura/altura)
 *  B) por rota: quebra da cadeia em fileiras de até TARGET_ROW_W;
 *     a caixa reserva a lacuna após a fileira 0 (estica ROW_GAP se precisar)
 *  C) colunas laterais de roteadores (apenas roteadores existentes) + largura do canvas + título sem colidir com o logo
 *  D) coordenadas absolutas: pilha vertical das bandas (BAND_GAP)
 *  E) roteadores empilhados nas colunas, sem colisão
 *  F) linhas nó→nó (corredor limpo abaixo da caixa/fileira) e links roteador↔nó com pontos de chegada distribuídos
 */
function computeLayout(p: Projeto, hasLogo = true): Layout {
  /* ---- A) geometria global dos nós (grade uniforme) ---- */
  let uniformW = NODE_MIN_W;
  let maxTextLines = 2;
  for (const r of p.rotas) {
    for (const eq of r.equipamentos) {
      if (!equipTemConteudo(eq)) continue;
      const g = nodeGeometry(eq);
      uniformW = Math.max(uniformW, g.w);
      const total = g.lines1.length + (g.line2 ? 1 : 0) + (g.line3 ? 1 : 0);
      maxTextLines = Math.max(maxTextLines, Math.min(Math.max(total, 1), 6));
    }
  }
  const nodeH = 24 + maxTextLines * 17;

  /* ---- B) fileiras e caixas por rota (coordenadas RELATIVAS, por enquanto) ---- */
  interface BandRel {
    rota: Rota;
    geos: NodeGeo[];
    rowIdx: number[];
    relX: number[];
    rowYs: number[];
    rowCount: number;
    relW: number;
    relH: number;
    box: Omit<BoxPaint, 'x' | 'y'> | null;
  }
  const bandsRel: BandRel[] = [];

  for (const rota of p.rotas) {
    const eqs = rota.equipamentos.filter(equipTemConteudo);
    if (!eqs.length) continue;

    // quebra em fileiras enquanto couber em TARGET_ROW_W
    const geos: NodeGeo[] = [];
    const rowIdx: number[] = [];
    const relX: number[] = [];
    const rowWidths: number[] = [];
    let rowCount = 0;
    let x = 0;
    for (const eq of eqs) {
      if (rowCount === 0 || x + uniformW > TARGET_ROW_W) {
        rowCount += 1;
        x = 0;
        rowWidths.push(0);
      }
      geos.push({ ...nodeGeometry(eq), w: uniformW, h: nodeH });
      rowIdx.push(rowCount - 1);
      relX.push(x);
      rowWidths[rowCount - 1] = x + uniformW;
      x += uniformW + COL_GAP;
    }

    // caixa de informação (se ligada) — medida com a MESMA fórmula da pintura
    const boxRel = rota.caixa.enabled ? measureInfoBox(rota.caixa) : null;

    // y relativo das fileiras; a lacuna 0 é esticada para caber a caixa + corredor de retorno
    const rowGap0 = boxRel ? Math.max(ROW_GAP_BASE, boxRel.h + 84) : ROW_GAP_BASE;
    const rowYs: number[] = [];
    for (let i = 0; i < rowCount; i++) {
      rowYs.push(i === 0 ? 0 : rowYs[i - 1] + nodeH + (i === 1 ? rowGap0 : ROW_GAP_BASE));
    }

    let relH = rowYs[rowCount - 1] + nodeH + 8;
    const relW = Math.max(...rowWidths, boxRel ? boxRel.w : 0);

    if (rowCount === 1 && boxRel) {
      // cadeia em 1 fileira só → a caixa fica logo abaixo, dentro da banda
      relH = nodeH + 45 + boxRel.h;
    }

    bandsRel.push({ rota, geos, rowIdx, relX, rowYs, rowCount, relW, relH, box: boxRel });
  }

  /* ---- C) colunas laterais de roteadores (somente roteadores existentes em p.routers) ---- */
  const leftRouters: RouterItem[] = [];
  const rightRouters: RouterItem[] = [];
  const seenLeft = new Set<string>();
  const seenRight = new Set<string>();

  for (const br of bandsRel) {
    const orig = resolveRouteRouter(p.routers, br.rota.origemId, br.rota.origem);
    if (orig && !seenLeft.has(orig.id)) {
      seenLeft.add(orig.id);
      leftRouters.push(orig);
    }
    const dest = resolveRouteRouter(p.routers, br.rota.destinoId, br.rota.destino);
    if (dest && !seenRight.has(dest.id)) {
      seenRight.add(dest.id);
      rightRouters.push(dest);
    }
  }

  const geoLeft = leftRouters.map((r) => routerGeometry(r.nome));
  const geoRight = rightRouters.map((r) => routerGeometry(r.nome));
  const colWLeft = geoLeft.length ? Math.max(...geoLeft.map((g) => g.w)) + ROUTER_COL_PAD : 0;
  const colWRight = geoRight.length ? Math.max(...geoRight.map((g) => g.w)) + ROUTER_COL_PAD : 0;

  const contentX0 = MARGIN + colWLeft;
  const contentW = Math.max(...bandsRel.map((b) => b.relW), 600);
  const baseW = Math.round(MARGIN + colWLeft + contentW + 18 + colWRight + MARGIN);

  /* ---- Título sem sobrepor o logotipo ---- */
  const cleanTitle = (p.titulo || '').trim();
  const logoRight = hasLogo ? LOGO_X + LOGO_W + TITLE_LOGO_GAP : MARGIN;
  let W = baseW;
  let titleLines: string[] = [];
  let titleX = W / 2;
  const titleY0 = MARGIN + 26;

  if (cleanTitle) {
    const rawTitleW = mw(cleanTitle, TITLE_FONT);
    if (baseW >= 2 * logoRight + rawTitleW && rawTitleW <= TITLE_MAX_W) {
      titleLines = [cleanTitle];
      titleX = W / 2;
    } else {
      // Em mapas estreitos/vazios, expande suavemente p/ evitar aperto, mantendo teto razoável
      W = Math.max(baseW, Math.min(Math.ceil(logoRight + rawTitleW + MARGIN), 1160));
      const availW = Math.max(220, Math.min(W - MARGIN - logoRight, TITLE_MAX_W));
      titleLines = wrapText(cleanTitle, 64, 2, TITLE_FONT, availW);
      const maxLineW = Math.max(...titleLines.map((l) => mw(l, TITLE_FONT)), 0);
      titleX = W / 2 - maxLineW / 2 >= logoRight ? W / 2 : logoRight + availW / 2;
    }
  }
  const titleAreaH = TITLE_H + Math.max(0, titleLines.length - 1) * 32;

  /* ---- D) coordenadas absolutas (pilha vertical das bandas) ---- */
  const bands: Band[] = [];
  const nodeLinks: Layout['nodeLinks'] = [];
  const gutterX = contentX0 + contentW + 16;
  const leftGutterX = contentX0 - 16;
  let cursorY = titleAreaH + 20;
  const useMultiColor = bandsRel.length > 1;

  bandsRel.forEach((br, bandIdx) => {
    const colorIdx = useMultiColor ? bandIdx % ROUTE_COLORS.length : 0;
    const color = ROUTE_COLORS[colorIdx];

    const seq: NodePos[] = br.geos.map((g, i) => ({
      ...g,
      x: contentX0 + br.relX[i],
      y: cursorY + br.rowYs[br.rowIdx[i]],
      rowIdx: br.rowIdx[i],
    }));

    // caixa: centralizada na largura do conteúdo, na lacuna após a fileira 0
    let boxAbs: BoxPaint | null = null;
    if (br.box) {
      boxAbs = {
        ...br.box,
        x: contentX0 + Math.max(0, (contentW - br.box.w) / 2),
        y: cursorY + br.rowYs[0] + nodeH + 36,
      };
    }

    bands.push({
      rotaId: br.rota.id,
      rotaNome: br.rota.nome,
      colorIdx,
      color,
      seq,
      box: boxAbs,
      top: cursorY,
      bottom: cursorY + br.relH,
    });

    /* ---- F1) linhas nó→nó: reta na mesma fileira; cotovelo limpo no corredor
                entre fileiras (abaixo da caixa e acima da fileira seguinte),
                nunca cruzando nós nem confundindo com links do roteador. ---- */
    for (let k = 0; k < seq.length - 1; k++) {
      const a = seq[k];
      const b = seq[k + 1];
      const cyA = a.y + a.h / 2;
      const cyB = b.y + b.h / 2;
      if (Math.abs(cyA - cyB) < 1) {
        nodeLinks.push({ pts: [[a.x + a.w, cyA], [b.x, cyA]], color });
      } else {
        const corridorY = b.y - 20;
        nodeLinks.push({
          pts: [
            [a.x + a.w, cyA],
            [gutterX, cyA],
            [gutterX, corridorY],
            [leftGutterX, corridorY],
            [leftGutterX, cyB],
            [b.x, cyB],
          ],
          color,
        });
      }
    }

    cursorY += br.relH + BAND_GAP;
  });

  const bandByRotaId = new Map(bands.map((b) => [b.rotaId, b]));

  /* ---- E) roteadores empilhados nas colunas laterais ---- */
  const routers: RouterPos[] = [];
  const stackSide = (
    itemsList: RouterItem[],
    geos: RouterGeo[],
    side: 'left' | 'right'
  ) => {
    if (!itemsList.length) return;
    const items = itemsList.map((router, i) => {
      const ys: number[] = [];
      for (const br of bandsRel) {
        const resolved =
          side === 'left'
            ? resolveRouteRouter(p.routers, br.rota.origemId, br.rota.origem)
            : resolveRouteRouter(p.routers, br.rota.destinoId, br.rota.destino);
        if (!resolved || resolved.id !== router.id) continue;
        const band = bandByRotaId.get(br.rota.id);
        if (!band || !band.seq.length) continue;
        const anchor = side === 'left' ? band.seq[0] : band.seq[band.seq.length - 1];
        ys.push(anchor.y + anchor.h / 2);
      }
      const centerY = ys.length ? ys.reduce((s, v) => s + v, 0) / ys.length : titleAreaH + 80;
      return { router, geo: geos[i], centerY };
    });
    items.sort((a, b) => a.centerY - b.centerY);
    let lastBottom = titleAreaH;
    for (const it of items) {
      const y = Math.max(it.centerY - it.geo.h / 2, lastBottom + 26, titleAreaH + 10);
      lastBottom = y + it.geo.h;
      routers.push({
        id: it.router.id,
        nome: it.router.nome,
        x: side === 'left' ? MARGIN : W - MARGIN - it.geo.w,
        y,
        w: it.geo.w,
        h: it.geo.h,
        lines1: it.geo.lines1,
        side,
      });
    }
  };
  stackSide(leftRouters, geoLeft, 'left');
  stackSide(rightRouters, geoRight, 'right');

  const maxRouterBottom = routers.reduce((m, r) => Math.max(m, r.y + r.h), 0);
  const H = Math.round(Math.max(cursorY - BAND_GAP + MARGIN, maxRouterBottom + MARGIN, titleAreaH + 140, 420));

  /* ---- F2) links roteador ↔ nó com pontos distribuídos quando múltiplas rotas compartilham o mesmo roteador ---- */
  interface PendingLink {
    router: RouterPos;
    nodeX: number;
    nodeY: number;
    arrow: boolean;
    color: string;
    colorIdx: number;
    side: 'left' | 'right';
  }
  const grouped = new Map<string, PendingLink[]>();
  const pushPending = (key: string, link: PendingLink) => {
    const arr = grouped.get(key) ?? [];
    arr.push(link);
    grouped.set(key, arr);
  };

  for (const br of bandsRel) {
    const band = bandByRotaId.get(br.rota.id);
    if (!band || !band.seq.length) continue;
    const first = band.seq[0];
    const last = band.seq[band.seq.length - 1];

    const orig = resolveRouteRouter(p.routers, br.rota.origemId, br.rota.origem);
    if (orig) {
      const rbL = routers.find((x) => x.side === 'left' && x.id === orig.id);
      if (rbL) {
        pushPending(`L:${rbL.id}`, {
          router: rbL,
          nodeX: first.x,
          nodeY: first.y + first.h / 2,
          arrow: false,
          color: band.color,
          colorIdx: band.colorIdx,
          side: 'left',
        });
      }
    }

    const dest = resolveRouteRouter(p.routers, br.rota.destinoId, br.rota.destino);
    if (dest) {
      const rbR = routers.find((x) => x.side === 'right' && x.id === dest.id);
      if (rbR) {
        pushPending(`R:${rbR.id}`, {
          router: rbR,
          nodeX: last.x + last.w,
          nodeY: last.y + last.h / 2,
          arrow: !!br.rota.setaUltimoLink,
          color: band.color,
          colorIdx: band.colorIdx,
          side: 'right',
        });
      }
    }
  }

  const routerLinks: Layout['routerLinks'] = [];
  for (const links of grouped.values()) {
    links.sort((a, b) => a.nodeY - b.nodeY);
    const n = links.length;
    links.forEach((lk, idx) => {
      const spread = n > 1 ? Math.min(12, lk.router.h * 0.28) : 0;
      const offset = n > 1 ? ((idx / (n - 1)) * 2 - 1) * spread : 0;
      const ry = lk.router.y + lk.router.h / 2 + offset;
      if (lk.side === 'left') {
        routerLinks.push({
          x1: lk.router.x + lk.router.w,
          y1: ry,
          x2: lk.nodeX,
          y2: lk.nodeY,
          arrow: false,
          color: lk.color,
          colorIdx: lk.colorIdx,
        });
      } else {
        routerLinks.push({
          x1: lk.nodeX,
          y1: lk.nodeY,
          x2: lk.router.x,
          y2: ry,
          arrow: lk.arrow,
          color: lk.color,
          colorIdx: lk.colorIdx,
        });
      }
    });
  }

  /* ---- Resumo acessível p/ <desc> do SVG ---- */
  const summary =
    bands.length === 0
      ? 'Mapa de topologia vazio. Adicione uma rota com equipamentos para gerar o diagrama.'
      : `Diagrama de topologia com ${routers.length} roteador(es) e ${bands.length} rota(s): ` +
        bandsRel
          .map((br, i) => {
            const orig = resolveRouteRouter(p.routers, br.rota.origemId, br.rota.origem)?.nome || 'sem origem';
            const dest = resolveRouteRouter(p.routers, br.rota.destinoId, br.rota.destino)?.nome || 'sem destino';
            const label = br.rota.nome.trim() || `Rota ${i + 1}`;
            return `${label} (${orig} para ${dest}, ${br.geos.length} equipamento(s))`;
          })
          .join('; ') +
        '.';

  return {
    W,
    H,
    title: p.titulo,
    titleLines,
    titleX,
    titleY0,
    bands,
    nodeLinks,
    routerLinks,
    routers,
    summary,
    empty: bands.length === 0,
  };
}

/* ========================= PERSISTÊNCIA / DOWNLOAD ========================= */

const LOGO_KEY = 'topoCustomLogo';         // logotipo personalizado ("Novo projeto"/"Limpar" nunca apagam)
const PROJ_KEY = 'topoProject';            // autosave local (espelho do banco)
const PROJ_TS_KEY = 'topoProjectUpdatedAt'; // carimbo ISO do autosave local
const LOCAL_ARCHIVE_KEY = 'topoProjectArchive'; // histórico local (até 5 projetos anteriores p/ desfazer)
const TOPO_COL = 'topologia_projetos';     // coleção no Firestore dbRede
const CURRENT_DOC_ID = 'atual';            // documento do projeto em edição

function readLocalArchive(): ArchivedProjeto[] {
  try {
    const raw = localStorage.getItem(LOCAL_ARCHIVE_KEY);
    if (!raw) return [];
    const arr = JSON.parse(raw);
    return Array.isArray(arr) ? arr : [];
  } catch {
    return [];
  }
}

function pushLocalArchive(entry: ArchivedProjeto): ArchivedProjeto[] {
  const next = [entry, ...readLocalArchive()].slice(0, 5);
  try {
    localStorage.setItem(LOCAL_ARCHIVE_KEY, JSON.stringify(next));
  } catch { /* quota */ }
  return next;
}

const slug = (s: string) =>
  (s || 'topologia').trim().toLowerCase().replace(/[^\w-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'topologia';

function download(url: string, filename: string, revoke = false) {
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  if (revoke) setTimeout(() => URL.revokeObjectURL(url), 4000);
}

function dataUriToBlob(dataUri: string): Blob {
  const [meta, b64] = dataUri.split(',');
  const bin = atob(b64);
  const arr = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
  return new Blob([arr], { type: meta.split(':')[1]?.split(';')[0] || 'image/png' });
}

/** Remove `undefined` recursivamente (Firestore não aceita) e preserva strings/arrays/objetos. */
function sanitizeForFirestore(value: unknown): any {
  if (Array.isArray(value)) return value.filter((v) => v !== undefined).map((v) => sanitizeForFirestore(v));
  if (value && typeof value === 'object') {
    const clean: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (v !== undefined) clean[k] = sanitizeForFirestore(v);
    }
    return clean;
  }
  return value ?? '';
}

/** Indica se o projeto tem conteúdo (não vazio) — usado para seedar/arquivar. */
function projetoTemDados(p: Projeto): boolean {
  return Boolean(
    (p.titulo && p.titulo.trim()) ||
    p.rotas.length > 0 ||
    p.routers.some((r) => r.nome.trim())
  );
}

/* ========================= CSV (exportar/importar — ida e volta exata) =========================
   Formato de uma linha por registro (Tudo em uma planilha, separador ";" para Excel pt-BR):
     PROJETO  → título do diagrama
     ROTEADOR → 1 linha por roteador/switch (ordem define a posição na coluna lateral)
     ROTA     → 1 linha por rota (nome, origem, destino, seta, e os campos da caixa)
     EQUIP    → 1 linha por equipamento de transmissão (ordem dentro da rota)
   Quebras de linha nos campos de texto viram o marcador literal "\n" (e "\" vir "\\"),
   então o arquivo é sempre uma linha por registro — parsing determinístico.
   Redesenho: o layout é função pura dos dados ⇒ importar o CSV recria o mapa idêntico.
   ============================================================================================== */

const CSV_SEP = ';';
const CSV_HEADER = [
  'TIPO',
  'TITULO_PROJETO',
  'ORDEM_ROTEADOR',
  'ORDEM_ROTA',
  'NOME_ROTA',
  'ORIGEM',
  'DESTINO',
  'SETA',
  'ORDEM_EQ',
  'SITE',
  'FABRICANTE',
  'OBS',
  'CAIXA_ON',
  'TITULO_CAIXA',
  'DESC_CAIXA',
  'DETALHES_CAIXA',
];

/** Escapo barra invertida e converto quebras de linha reais no marcador "\n" (texto). */
const encCell = (s: string) =>
  String(s ?? '')
    .replace(/\\/g, '\\\\')
    .replace(/\r\n?/g, '\n')
    .replace(/\n/g, '\\n');

/** Volta: marcador "\n" → quebra real; "\\" → "\". */
const decCell = (s: string) => {
  const tmp = '\u0001';
  return String(s ?? '')
    .replace(/\\\\/g, tmp)
    .replace(/\\n/g, '\n')
    .replace(tmp, '\\');
};

/** Célula CSV: entre aspas se contém separador/àspas (RFC 4180). */
const csvCell = (v: string) =>
  v.includes(CSV_SEP) || v.includes('"')
    ? '"' + v.replace(/"/g, '""') + '"'
    : v;

/** Lê uma linha CSV respeitando aspas. */
function parseCsvLine(line: string): string[] {
  const out: string[] = [];
  let cur = '';
  let inQ = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (inQ) {
      if (c === '"') {
        if (line[i + 1] === '"') { cur += '"'; i++; }
        else inQ = false;
      } else cur += c;
    } else if (c === '"') inQ = true;
    else if (c === CSV_SEP) { out.push(cur); cur = ''; }
    else cur += c;
  }
  out.push(cur);
  return out;
}

const boolCell = (s: string) => /^(1|true|sim|ok|x)$/i.test(String(s ?? '').trim());

/** Gera o CSV completo do projeto (uma linha por registro). Exportado p/ teste de round-trip. */
export function buildCsv(p: Projeto): string {
  const rows: string[][] = [];
  const newRow = () => {
    const r = new Array<string>(CSV_HEADER.length).fill('');
    rows.push(r);
    return r;
  };
  // escreve por NOME de coluna — impossível desalinhar com o header
  const put = (r: string[], name: string, v: string | number | boolean) => {
    r[CSV_HEADER.indexOf(name)] = typeof v === 'boolean' ? v ? '1' : '0' : encCell(String(v ?? ''));
  };

  const projRow = newRow();
  put(projRow, 'TIPO', 'PROJETO');
  put(projRow, 'TITULO_PROJETO', p.titulo);

  p.routers.forEach((r, i) => {
    if (!r.nome.trim()) return;
    const row = newRow();
    put(row, 'TIPO', 'ROTEADOR');
    put(row, 'ORDEM_ROTEADOR', i + 1);
    put(row, 'NOME_ROTA', r.nome);
  });

  p.rotas.forEach((rota, i) => {
    const temCadeia = rota.equipamentos.some(equipTemConteudo);
    if (!temCadeia && !rota.nome.trim()) return;
    const ordem = i + 1;

    const rRow = newRow();
    put(rRow, 'TIPO', 'ROTA');
    put(rRow, 'ORDEM_ROTA', ordem);
    put(rRow, 'NOME_ROTA', rota.nome);
    put(rRow, 'ORIGEM', rota.origem);
    put(rRow, 'DESTINO', rota.destino);
    put(rRow, 'SETA', rota.setaUltimoLink);
    put(rRow, 'CAIXA_ON', rota.caixa.enabled);
    put(rRow, 'TITULO_CAIXA', rota.caixa.titulo);
    put(rRow, 'DESC_CAIXA', rota.caixa.desc);
    put(rRow, 'DETALHES_CAIXA', rota.caixa.detalhes);

    rota.equipamentos
      .filter(equipTemConteudo)
      .forEach((e, k) => {
        const eRow = newRow();
        put(eRow, 'TIPO', 'EQUIP');
        put(eRow, 'ORDEM_ROTA', ordem);
        put(eRow, 'ORDEM_EQ', k + 1);
        put(eRow, 'SITE', e.site);
        put(eRow, 'FABRICANTE', e.fabricante);
        put(eRow, 'OBS', e.obs);
      });
  });

  return rows.map((r) => r.map(csvCell).join(CSV_SEP)).join('\r\n');
}

interface ParseCsvResult {
  ok: boolean;
  error?: string;
  projeto?: Projeto;
}

/** Reconstrói o projeto a partir do CSV gerado por buildCsv (ida e volta exata). Exportado p/ teste. */
export function parseCsv(text: string): ParseCsvResult {
  const clean = String(text ?? '').replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const lines = clean.split('\n').filter((l) => l.trim().length > 0);
  if (!lines.length) return { ok: false, error: 'Arquivo CSV vazio.' };

  const header = parseCsvLine(lines[0]).map((h) => h.trim().toUpperCase());
  const hasHeader = header[0] === 'TIPO';
  const dataLines = hasHeader ? lines.slice(1) : lines;
  // índices das colunas: usa o header quando presente; senão assume o formato canônico
  const idx: Record<string, number> = hasHeader
    ? Object.fromEntries(CSV_HEADER.map((h, i) => [h, header.indexOf(h)]))
    : Object.fromEntries(CSV_HEADER.map((h, i) => [h, i]));
  if (idx.TIPO < 0) return { ok: false, error: 'CSV sem a coluna TIPO — use o arquivo exportado por esta ferramenta.' };

  const projeto: Projeto = { titulo: '', routers: [], rotas: [] };
  const rotasMap = new Map<number, Rota>();

  for (let li = 0; li < dataLines.length; li++) {
    const cells = parseCsvLine(dataLines[li]);
    const at = (name: string) => decCell(cells[idx[name]] ?? '');
    const tipo = at('TIPO').trim().toUpperCase();

    if (tipo === 'PROJETO') {
      projeto.titulo = at('TITULO_PROJETO');
    } else if (tipo === 'ROTEADOR') {
      const ordem = parseInt(at('ORDEM_ROTEADOR').trim(), 10);
      const item: RouterItem = { id: uid(), nome: at('NOME_ROTA') };
      if (Number.isFinite(ordem)) (item as RouterItem & { ordem?: number }).ordem = ordem;
      projeto.routers.push(item);
    } else if (tipo === 'ROTA') {
      const ordem = parseInt(at('ORDEM_ROTA').trim(), 10);
      if (!Number.isFinite(ordem)) continue;
      const rota: Rota = {
        id: uid(),
        nome: at('NOME_ROTA'),
        origem: at('ORIGEM'),
        destino: at('DESTINO'),
        equipamentos: [],
        setaUltimoLink: boolCell(at('SETA')),
        caixa: {
          enabled: boolCell(at('CAIXA_ON')),
          titulo: at('TITULO_CAIXA'),
          desc: at('DESC_CAIXA'),
          detalhes: at('DETALHES_CAIXA'),
        },
      };
      rotasMap.set(ordem, rota);
    } else if (tipo === 'EQUIP') {
      const ordem = parseInt(at('ORDEM_ROTA').trim(), 10);
      const ordemEq = parseInt(at('ORDEM_EQ').trim(), 10);
      const rota = rotasMap.get(ordem);
      if (!rota) continue; // linha de equip antes da rota → resolvida depois
      const eq: TranspEquip = { site: at('SITE'), fabricante: at('FABRICANTE'), obs: at('OBS') };
      (rota as Rota & { _pend?: Array<{ ordemEq: number; eq: TranspEquip }> })._pend =
        (rota as Rota & { _pend?: Array<{ ordemEq: number; eq: TranspEquip }> })._pend ?? [];
      (rota as Rota & { _pend?: Array<{ ordemEq: number; eq: TranspEquip }> })._pend!.push({ ordemEq, eq });
    } else {
      continue; // linha desconhecida — ignora sem quebrar o resto
    }
  }

  if (!rotasMap.size) return { ok: false, error: 'CSV sem registros de ROTA — use o arquivo exportado por esta ferramenta.' };

  // ordena rotas por ORDEM_ROTA e equipamentos por ORDEM_EQ
  const rotas = [...rotasMap.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([, r]) => {
      const pend = (r as Rota & { _pend?: Array<{ ordemEq: number; eq: TranspEquip }> })._pend ?? [];
      pend.sort((a, b) => a.ordemEq - b.ordemEq);
      return { id: r.id, nome: r.nome, origem: r.origem, destino: r.destino, equipamentos: pend.map((x) => x.eq), setaUltimoLink: r.setaUltimoLink, caixa: r.caixa };
    });

  // ordena roteadores por ORDEM_ROTEADOR quando disponível
  const routersSorted = projeto.routers
    .map((r) => ({ r, o: (r as RouterItem & { ordem?: number }).ordem ?? Number.MAX_SAFE_INTEGER }))
    .sort((a, b) => a.o - b.o)
    .map(({ r }) => ({ id: r.id, nome: r.nome }));

  return { ok: true, projeto: { titulo: projeto.titulo, routers: routersSorted.length ? routersSorted : projeto.routers, rotas } };
}

/** Carimbo de data (ISO) para comparações nuvem ↔ local. */
const nowIso = () => new Date().toISOString();

/* ========================= COMPONENTE ========================= */

const TopologiaTab: React.FC<Props> = ({ showToast, localMode = false }) => {
  /* projeto + autosave local imediato (o espelho na nuvem só roda quando autorizado) */
  const [proj, setProj] = useState<Projeto>(() => {
    try {
      const raw = localStorage.getItem(PROJ_KEY);
      if (raw) return normalizeProject(JSON.parse(raw) as Partial<Projeto>);
    } catch { /* ignora quota/corrupção */ }
    return projetoVazio();
  });

  /* histórico local para permitir "Desfazer / Restaurar anterior" mesmo sem nuvem */
  const [lastArchived, setLastArchived] = useState<ArchivedProjeto | null>(() => readLocalArchive()[0] ?? null);

  /* aba mobile (Editar / Diagrama) — evita rolar >4000px em telas estreitas */
  const [mobileTab, setMobileTab] = useState<'editar' | 'diagrama'>('editar');

  /* validação inline de roteadores (campos já tocados) */
  const [touchedRouters, setTouchedRouters] = useState<Record<string, boolean>>({});

  /* diálogo de confirmação reutilizável (roteador em uso / Novo projeto / Carregar exemplo) */
  const [confirmState, setConfirmState] = useState<{
    title: string;
    message: string;
    confirmLabel: string;
    danger?: boolean;
    onConfirm: () => void;
  } | null>(null);

  useEffect(() => {
    try {
      localStorage.setItem(PROJ_KEY, JSON.stringify(proj));
      localStorage.setItem(PROJ_TS_KEY, nowIso());
    } catch { /* quota */ }
  }, [proj]);

  /* ---------- persistência na nuvem (Firestore dbRede — coleção topologia_projetos) ----------
     • Em Modo Local (sem servidor/auth), não tenta gravar no Firestore automaticamente
       e não exibe avisos enganosos; o usuário pode tentar reconectar pelo botão dedicado.
     • Quando a nuvem falha (permissão/offline), para de tentar em segundo plano e informa
       com clareza que os dados estão salvos apenas neste dispositivo.                      */
  const [cloudStatus, setCloudStatus] = useState<'checking' | 'cloud' | 'local' | 'saving'>(
    localMode ? 'local' : 'checking'
  );
  const cloudAllowedRef = useRef<boolean>(!localMode);
  const skipCloudSave = useRef<boolean>(!localMode);
  const projRef = useRef(proj);
  projRef.current = proj;

  const pushCloud = useCallback(async (p: Projeto, ts: string): Promise<boolean> => {
    if (!cloudAllowedRef.current) return false;
    setCloudStatus('saving');
    try {
      await setDoc(
        doc(dbRede, TOPO_COL, CURRENT_DOC_ID),
        { ...sanitizeForFirestore(p), updatedAt: ts }
      );
      setCloudStatus('cloud');
      return true;
    } catch (err) {
      cloudAllowedRef.current = false;
      handleFirestoreError(err, OperationType.WRITE, `${TOPO_COL}/${CURRENT_DOC_ID}`);
      setCloudStatus('local');
      return false;
    }
  }, []);

  /**
   * Arquiva o projeto atual antes de substituí-lo.
   * Sempre guarda backup local (p/ botão "Restaurar anterior") e só confirma
   * arquivamento na nuvem depois de o `setDoc` realmente completar com sucesso.
   */
  const archiveProj = useCallback(
    async (p: Projeto, motivo: string): Promise<'cloud' | 'local' | 'empty'> => {
      if (!projetoTemDados(p)) return 'empty';
      const arquivadoEm = nowIso();
      const entry: ArchivedProjeto = { projeto: p, motivo, arquivadoEm };
      const hist = pushLocalArchive(entry);
      setLastArchived(hist[0] ?? entry);

      if (!cloudAllowedRef.current) return 'local';

      const id = `arq_${Date.now().toString(36)}_${uid()}`;
      const snapshot = { ...sanitizeForFirestore(p), motivo, arquivadoEm };
      try {
        await setDoc(doc(dbRede, TOPO_COL, id), snapshot);
        return 'cloud';
      } catch (err) {
        cloudAllowedRef.current = false;
        setCloudStatus('local');
        handleFirestoreError(err, OperationType.WRITE, `${TOPO_COL}/${id}`);
        return 'local';
      }
    },
    []
  );

  const connectCloud = useCallback(
    async (manual = false) => {
      setCloudStatus('checking');
      skipCloudSave.current = true;
      const localTs = (() => {
        try {
          const ts = localStorage.getItem(PROJ_TS_KEY);
          if (ts) return ts;
          const raw = localStorage.getItem(PROJ_KEY);
          return raw ? String((JSON.parse(raw) as { updatedAt?: string }).updatedAt ?? '') : '';
        } catch {
          return '';
        }
      })();
      try {
        const snap = await getDoc(doc(dbRede, TOPO_COL, CURRENT_DOC_ID));
        cloudAllowedRef.current = true;
        const cur = projRef.current;
        if (snap.exists()) {
          const cloud = snap.data() as Projeto & { updatedAt?: string };
          const cloudTs = String(cloud.updatedAt ?? '');
          const localRich = projetoTemDados(cur);
          const cloudRich = projetoTemDados(cloud);
          if (cloudRich && (!localRich || cloudTs >= localTs)) {
            setProj(normalizeProject(cloud));
            setCloudStatus('cloud');
          } else if (localRich) {
            await pushCloud(cur, nowIso());
          } else {
            setCloudStatus('cloud');
          }
        } else if (projetoTemDados(cur)) {
          await pushCloud(cur, nowIso());
        } else {
          setCloudStatus('cloud');
        }
        skipCloudSave.current = false;
        if (manual && cloudAllowedRef.current) {
          showToast('Conectado ao banco na nuvem com sucesso.', 'success');
        }
      } catch (err) {
        cloudAllowedRef.current = false;
        handleFirestoreError(err, OperationType.GET, `${TOPO_COL}/${CURRENT_DOC_ID}`);
        setCloudStatus('local');
        skipCloudSave.current = false;
        showToast(
          'Sem acesso à nuvem — o projeto continua salvo apenas neste dispositivo.',
          'warning'
        );
      }
    },
    [pushCloud, showToast]
  );

  // decisão inicial: em Modo Local fica local sem erros; caso contrário verifica a nuvem uma vez
  useEffect(() => {
    if (localMode) {
      cloudAllowedRef.current = false;
      skipCloudSave.current = false;
      setCloudStatus('local');
      return;
    }
    let active = true;
    if (active) connectCloud(false);
    return () => {
      active = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [localMode]);

  // autosave na nuvem: só dispara quando a nuvem está ativa e autorizada
  useEffect(() => {
    if (!cloudAllowedRef.current || cloudStatus === 'checking') return;
    const t = setTimeout(() => {
      if (skipCloudSave.current || !cloudAllowedRef.current) return;
      void pushCloud(proj, nowIso());
    }, 900);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [proj, cloudStatus === 'checking']);

  /* logotipo: padrão Vivo (embutido no bundle) + personalizado salvo em localStorage */
  const [customLogo, setCustomLogo] = useState<string>(() => localStorage.getItem(LOGO_KEY) || '');
  const logoDataUri = customLogo || defaultLogoDataUri;

  const onLogoUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0];
    if (!f) return;
    if (f.type && !f.type.startsWith('image/')) {
      showToast('Selecione um arquivo de imagem válido (PNG, JPG, SVG ou WebP).', 'error');
      e.target.value = '';
      return;
    }
    if (f.size > 512 * 1024) {
      showToast('Logotipo muito grande (máx. 512 KB).', 'warning');
      e.target.value = '';
      return;
    }
    const rd = new FileReader();
    rd.onload = () => {
      const uri = String(rd.result);
      setCustomLogo(uri);
      try { localStorage.setItem(LOGO_KEY, uri); } catch { /* quota */ }
      showToast('Logotipo atualizado e salvo neste dispositivo.', 'success');
    };
    rd.readAsDataURL(f);
    e.target.value = '';
  };

  const restaurarLogo = () => {
    setCustomLogo('');
    localStorage.removeItem(LOGO_KEY);
    showToast('Logotipo padrão da Vivo restaurado.', 'info');
  };

  /* validação de nomes de roteadores (repetidos / vazios) */
  const duplicateRouterIds = useMemo(() => {
    const counts = new Map<string, number>();
    for (const r of proj.routers) {
      const key = r.nome.trim().toLowerCase();
      if (!key) continue;
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    const dup = new Set<string>();
    for (const r of proj.routers) {
      const key = r.nome.trim().toLowerCase();
      if (key && (counts.get(key) ?? 0) > 1) dup.add(r.id);
    }
    return dup;
  }, [proj.routers]);

  const handleRouterBlur = (router: RouterItem) => {
    setTouchedRouters((prev) => ({ ...prev, [router.id]: true }));
    const trimmed = router.nome.trim();
    if (!trimmed) return;
    const hasDup = proj.routers.some(
      (other) => other.id !== router.id && other.nome.trim().toLowerCase() === trimmed.toLowerCase()
    );
    if (hasDup) {
      showToast(`Já existe outro roteador com o nome "${trimmed}". Use nomes únicos.`, 'warning');
    }
  };

  /* edição — projeto */
  const setP = (patch: Partial<Projeto>) => setProj((p) => ({ ...p, ...patch }));
  const setRota = (id: string, patch: Partial<Rota>) =>
    setProj((p) => ({ ...p, rotas: p.rotas.map((r) => (r.id === id ? { ...r, ...patch } : r)) }));

  const setRotaEndpoint = (rotaId: string, side: 'origem' | 'destino', routerId: string) => {
    setProj((p) => {
      const target = routerId ? p.routers.find((r) => r.id === routerId) : undefined;
      return {
        ...p,
        rotas: p.rotas.map((r) => {
          if (r.id !== rotaId) return r;
          if (side === 'origem') {
            return { ...r, origemId: target?.id, origem: target ? target.nome : '' };
          }
          return { ...r, destinoId: target?.id, destino: target ? target.nome : '' };
        }),
      };
    });
  };

  /* renomear roteador mantém sincronizadas todas as rotas vinculadas a ele */
  const setRouter = (id: string, nome: string) =>
    setProj((p) => {
      const prev = p.routers.find((r) => r.id === id);
      const oldTrim = (prev?.nome || '').trim();
      return {
        ...p,
        routers: p.routers.map((r) => (r.id === id ? { ...r, nome } : r)),
        rotas: p.rotas.map((rota) => {
          const matchOrig = rota.origemId === id || (!rota.origemId && oldTrim && rota.origem.trim() === oldTrim);
          const matchDest = rota.destinoId === id || (!rota.destinoId && oldTrim && rota.destino.trim() === oldTrim);
          if (!matchOrig && !matchDest) return rota;
          return {
            ...rota,
            ...(matchOrig ? { origem: nome, origemId: id } : {}),
            ...(matchDest ? { destino: nome, destinoId: id } : {}),
          };
        }),
      };
    });

  const addRota = () => setProj((p) => ({ ...p, rotas: [...p.rotas, novaRota()] }));
  const delRota = (id: string) => setProj((p) => ({ ...p, rotas: p.rotas.filter((r) => r.id !== id) }));
  const moveRota = (id: string, d: -1 | 1) =>
    setProj((p) => {
      const i = p.rotas.findIndex((x) => x.id === id);
      const j = i + d;
      if (i < 0 || j < 0 || j >= p.rotas.length) return p;
      const rotas = [...p.rotas];
      [rotas[i], rotas[j]] = [rotas[j], rotas[i]];
      return { ...p, rotas };
    });

  const setEquip = (rotaId: string, idx: number, patch: Partial<TranspEquip>) =>
    setProj((p) => ({
      ...p,
      rotas: p.rotas.map((r) =>
        r.id === rotaId
          ? { ...r, equipamentos: r.equipamentos.map((e, k) => (k === idx ? { ...e, ...patch } : e)) }
          : r
      ),
    }));
  const addEquip = (rotaId: string) =>
    setProj((p) => ({
      ...p,
      rotas: p.rotas.map((r) =>
        r.id === rotaId ? { ...r, equipamentos: [...r.equipamentos, equipamentoVazio()] } : r
      ),
    }));
  const delEquip = (rotaId: string, idx: number) =>
    setProj((p) => ({
      ...p,
      rotas: p.rotas.map((r) =>
        r.id === rotaId ? { ...r, equipamentos: r.equipamentos.filter((_, k) => k !== idx) } : r
      ),
    }));
  const moveEquip = (rotaId: string, idx: number, d: -1 | 1) =>
    setProj((p) => ({
      ...p,
      rotas: p.rotas.map((r) => {
        if (r.id !== rotaId) return r;
        const j = idx + d;
        if (j < 0 || j >= r.equipamentos.length) return r;
        const eq = [...r.equipamentos];
        [eq[idx], eq[j]] = [eq[j], eq[idx]];
        return { ...r, equipamentos: eq };
      }),
    }));

  const addRouter = () => setProj((p) => ({ ...p, routers: [...p.routers, { id: uid(), nome: '' }] }));

  /* remove o roteador E limpa todas as rotas que apontavam para ele (nunca sobra referência órfã no SVG) */
  const executeDelRouter = (id: string) => {
    setProj((p) => {
      const target = p.routers.find((r) => r.id === id);
      const oldTrim = (target?.nome || '').trim();
      return {
        ...p,
        routers: p.routers.filter((r) => r.id !== id),
        rotas: p.rotas.map((rota) => {
          const matchOrig = rota.origemId === id || (!rota.origemId && oldTrim && rota.origem.trim() === oldTrim);
          const matchDest = rota.destinoId === id || (!rota.destinoId && oldTrim && rota.destino.trim() === oldTrim);
          if (!matchOrig && !matchDest) return rota;
          return {
            ...rota,
            ...(matchOrig ? { origem: '', origemId: undefined } : {}),
            ...(matchDest ? { destino: '', destinoId: undefined } : {}),
          };
        }),
      };
    });
  };

  const delRouter = (id: string) => {
    const target = proj.routers.find((r) => r.id === id);
    const oldTrim = (target?.nome || '').trim();
    const usedCount = proj.rotas.filter((rota) => {
      const matchOrig = rota.origemId === id || (!rota.origemId && oldTrim && rota.origem.trim() === oldTrim);
      const matchDest = rota.destinoId === id || (!rota.destinoId && oldTrim && rota.destino.trim() === oldTrim);
      return matchOrig || matchDest;
    }).length;

    if (usedCount > 0) {
      setConfirmState({
        title: 'Remover roteador em uso?',
        message: `O roteador "${oldTrim || '(sem nome)'}" está vinculado a ${usedCount} rota(s). Remover mesmo assim e limpar a seleção nessas rotas?`,
        confirmLabel: 'Remover roteador',
        danger: true,
        onConfirm: () => {
          executeDelRouter(id);
          setConfirmState(null);
          showToast('Roteador removido e rotas atualizadas.', 'info');
        },
      });
      return;
    }
    executeDelRouter(id);
  };

  const moveRouter = (id: string, d: -1 | 1) =>
    setProj((p) => {
      const i = p.routers.findIndex((x) => x.id === id);
      const j = i + d;
      if (i < 0 || j < 0 || j >= p.routers.length) return p;
      const rs = [...p.routers];
      [rs[i], rs[j]] = [rs[j], rs[i]];
      return { ...p, routers: rs };
    });

  /* import/export JSON */
  const exportJson = () => {
    const blob = new Blob([JSON.stringify(proj, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    download(url, `topologia_${slug(proj.titulo)}.json`, true);
    showToast('Projeto exportado (.json).', 'success');
  };

  const importJson = (e: React.ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0];
    if (!f) return;
    const rd = new FileReader();
    rd.onload = async () => {
      try {
        const p = JSON.parse(String(rd.result)) as Projeto;
        if (!p || !Array.isArray(p.rotas) || !Array.isArray(p.routers)) throw new Error('formato');
        await archiveProj(projRef.current, 'importar-json');
        userZoomedRef.current = false;
        setProj(normalizeProject(p));
        showToast('Projeto importado com sucesso.', 'success');
      } catch {
        showToast('Arquivo inválido: selecione um .json exportado por esta ferramenta.', 'error');
      }
    };
    rd.readAsText(f);
    e.target.value = '';
  };

  /* export/import CSV — planilha com roteadores, rotas, equipamentos e caixas;
     ao importar, o CSV reconstrói o projeto e o layout redesenha 1:1 (função pura dos dados) */
  const exportCsv = () => {
    const csv = '\uFEFF' + buildCsv(proj); // BOM p/ Excel abrir como UTF-8
    const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
    download(url, `topologia_${slug(proj.titulo)}.csv`, true);
    showToast('CSV exportado (roteadores, rotas, equipamentos e caixas).', 'success');
  };

  const importCsv = (e: React.ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0];
    if (!f) return;
    const rd = new FileReader();
    rd.onload = async () => {
      const res = parseCsv(String(rd.result));
      if (!res.ok || !res.projeto) {
        showToast(res.error || 'Falha ao ler o CSV.', 'error');
      } else {
        const archived = await archiveProj(projRef.current, 'importar-csv');
        userZoomedRef.current = false;
        setProj(normalizeProject(res.projeto));
        const suffix =
          archived === 'cloud'
            ? ' (anterior arquivado no banco).'
            : archived === 'local'
            ? ' (anterior salvo neste dispositivo).'
            : '.';
        showToast(
          `CSV importado: ${res.projeto.rotas.length} rota(s) restaurada(s)${suffix}`,
          'success'
        );
      }
    };
    rd.readAsText(f);
    e.target.value = '';
  };

  const doNovoProjeto = async () => {
    const archived = await archiveProj(projRef.current, 'novo-projeto');
    userZoomedRef.current = false;
    setTouchedRouters({});
    setProj(projetoVazio());
    if (archived === 'cloud') {
      showToast('Novo projeto criado — o anterior foi arquivado no banco. O logotipo é preservado.', 'info');
    } else if (archived === 'local') {
      showToast('Novo projeto criado — o anterior ficou salvo neste dispositivo (use "Restaurar anterior" se precisar).', 'info');
    } else {
      showToast('Novo projeto criado. O logotipo é preservado.', 'info');
    }
  };

  const novoProjeto = () => {
    if (!projetoTemDados(proj)) {
      void doNovoProjeto();
      return;
    }
    setConfirmState({
      title: 'Criar novo projeto?',
      message: cloudAllowedRef.current
        ? 'O projeto atual será substituído e uma cópia ficará arquivada no banco e neste dispositivo. O logotipo será preservado.'
        : 'O projeto atual será substituído (sem nuvem: uma cópia de segurança ficará salva neste dispositivo para restaurar se precisar). O logotipo será preservado.',
      confirmLabel: 'Criar novo projeto',
      onConfirm: () => {
        setConfirmState(null);
        void doNovoProjeto();
      },
    });
  };

  const doCarregarExemplo = async () => {
    const archived = await archiveProj(projRef.current, 'carregar-exemplo');
    userZoomedRef.current = false;
    setTouchedRouters({});
    setProj(normalizeProject(exemploBORACEIA()));
    if (archived === 'cloud') {
      showToast('Exemplo BORACEIA carregado (projeto anterior arquivado no banco).', 'success');
    } else if (archived === 'local') {
      showToast('Exemplo BORACEIA carregado (projeto anterior salvo neste dispositivo).', 'success');
    } else {
      showToast('Exemplo BORACEIA carregado.', 'success');
    }
  };

  const carregarExemplo = () => {
    if (!projetoTemDados(proj)) {
      void doCarregarExemplo();
      return;
    }
    setConfirmState({
      title: 'Carregar exemplo BORACEIA?',
      message: 'Isso substituirá o projeto em edição pelo exemplo BORACEIA (uma cópia do projeto atual ficará salva para restauração).',
      confirmLabel: 'Carregar exemplo',
      onConfirm: () => {
        setConfirmState(null);
        void doCarregarExemplo();
      },
    });
  };

  const restaurarAnterior = () => {
    if (!lastArchived) return;
    const prev = lastArchived.projeto;
    userZoomedRef.current = false;
    setProj(normalizeProject(prev));
    showToast('Projeto anterior restaurado.', 'success');
  };

  /* layout memoizado (função pura → só recalcula quando o projeto ou logo mudam) */
  const layout = useMemo(() => computeLayout(proj, Boolean(logoDataUri)), [proj, logoDataUri]);

  /* ---------- zoom, pan (arrastar), Ctrl+roda e pinça ----------
     • Auto-ajuste só roda enquanto o usuário NÃO alterou o zoom manualmente
       (evita o bug de o ResizeObserver resetar o zoom quando surgem barras de rolagem).
     • Observa o retângulo externo (getBoundingClientRect) para ignorar scrollbars. */
  const [zoom, setZoom] = useState(1);
  const [isPanning, setIsPanning] = useState(false);
  const zoomRef = useRef(zoom);
  zoomRef.current = zoom;
  const userZoomedRef = useRef(false);
  const lastBoxRef = useRef({ w: 0, h: 0 });
  const panRef = useRef<{ x: number; y: number; sl: number; st: number } | null>(null);
  const pinchRef = useRef<{ dist: number; zoom: number } | null>(null);
  const viewRef = useRef<HTMLDivElement>(null);

  const fitToScreen = useCallback(() => {
    const el = viewRef.current;
    if (!el || layout.W <= 0 || layout.H <= 0) return;
    const cw = el.clientWidth;
    const ch = el.clientHeight;
    if (cw < 40 || ch < 40) return;
    userZoomedRef.current = false;
    const s = Math.max(
      0.05,
      Math.min(3, Math.min((cw - 24) / layout.W, (ch - 24) / layout.H))
    );
    setZoom(Number(s.toFixed(2)));
  }, [layout.W, layout.H]);

  const applyManualZoom = useCallback((next: number) => {
    userZoomedRef.current = true;
    const clamped = Math.max(0.05, Math.min(4, Number(next.toFixed(2))));
    setZoom(clamped);
  }, []);

  const stepZoom = (dir: -1 | 1) => {
    const cur = zoomRef.current;
    const step = cur <= 0.25 && dir < 0 ? 0.05 : 0.2;
    applyManualZoom(cur + dir * step);
  };

  useEffect(() => {
    const el = viewRef.current;
    if (!el || layout.W <= 0 || layout.H <= 0) return;
    if (!userZoomedRef.current) {
      fitToScreen();
    }
    const rect0 = el.getBoundingClientRect();
    lastBoxRef.current = { w: rect0.width, h: rect0.height };

    const ro = new ResizeObserver(() => {
      if (userZoomedRef.current) return;
      const r = el.getBoundingClientRect();
      if (r.width < 40 || r.height < 40) return;
      if (
        Math.abs(r.width - lastBoxRef.current.w) > 2 ||
        Math.abs(r.height - lastBoxRef.current.h) > 2
      ) {
        lastBoxRef.current = { w: r.width, h: r.height };
        fitToScreen();
      }
    });
    ro.observe(el);

    const onWinResize = () => {
      if (!userZoomedRef.current) fitToScreen();
    };
    window.addEventListener('resize', onWinResize);
    return () => {
      ro.disconnect();
      window.removeEventListener('resize', onWinResize);
    };
  }, [layout.W, layout.H, mobileTab, fitToScreen]);

  // Ctrl/Cmd + roda do mouse e pinça (touch) no viewport do diagrama
  useEffect(() => {
    const el = viewRef.current;
    if (!el) return;

    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      const factor = e.deltaY < 0 ? 1.15 : 1 / 1.15;
      applyManualZoom(zoomRef.current * factor);
    };

    const touchDist = (t: TouchList) =>
      Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY);

    const onTouchStart = (e: TouchEvent) => {
      if (e.touches.length === 2) {
        pinchRef.current = { dist: touchDist(e.touches), zoom: zoomRef.current };
      }
    };
    const onTouchMove = (e: TouchEvent) => {
      if (e.touches.length === 2 && pinchRef.current && pinchRef.current.dist > 0) {
        e.preventDefault();
        const ratio = touchDist(e.touches) / pinchRef.current.dist;
        applyManualZoom(pinchRef.current.zoom * ratio);
      }
    };
    const onTouchEnd = () => {
      pinchRef.current = null;
    };

    el.addEventListener('wheel', onWheel, { passive: false });
    el.addEventListener('touchstart', onTouchStart, { passive: true });
    el.addEventListener('touchmove', onTouchMove, { passive: false });
    el.addEventListener('touchend', onTouchEnd, { passive: true });
    return () => {
      el.removeEventListener('wheel', onWheel);
      el.removeEventListener('touchstart', onTouchStart);
      el.removeEventListener('touchmove', onTouchMove);
      el.removeEventListener('touchend', onTouchEnd);
    };
  }, [applyManualZoom]);

  // Arrastar com o mouse para navegar no diagrama (pan)
  const onViewportMouseDown = (e: React.MouseEvent<HTMLDivElement>) => {
    if (e.button !== 0 || !viewRef.current) return;
    panRef.current = {
      x: e.clientX,
      y: e.clientY,
      sl: viewRef.current.scrollLeft,
      st: viewRef.current.scrollTop,
    };
    setIsPanning(true);
  };

  useEffect(() => {
    if (!isPanning) return;
    const onMove = (e: MouseEvent) => {
      const p = panRef.current;
      const el = viewRef.current;
      if (!p || !el) return;
      el.scrollLeft = p.sl - (e.clientX - p.x);
      el.scrollTop = p.st - (e.clientY - p.y);
    };
    const onUp = () => {
      panRef.current = null;
      setIsPanning(false);
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    return () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
  }, [isPanning]);

  /* exportação PNG / SVG / PDF */
  const svgRef = useRef<SVGSVGElement>(null);
  const fileInputLogoRef = useRef<HTMLInputElement>(null);
  const fileInputJsonRef = useRef<HTMLInputElement>(null);
  const fileInputCsvRef = useRef<HTMLInputElement>(null);

  /** Serializa o SVG da prévia (clone com namespaces explícitos p/ standalone). */
  const serializeSvg = (): string | null => {
    if (!svgRef.current) return null;
    const clone = svgRef.current.cloneNode(true) as SVGSVGElement;
    clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
    clone.setAttribute('xmlns:xlink', 'http://www.w3.org/1999/xlink');
    return new XMLSerializer().serializeToString(clone);
  };

  /** Desenha o SVG num canvas em alta resolução com fundo branco → dataURL PNG ou JPEG. */
  const renderRasterDataUrl = (
    scale = 2,
    mime: 'image/png' | 'image/jpeg' = 'image/png',
    quality = 0.92
  ): Promise<string> => {
    const s = serializeSvg();
    if (!s) return Promise.reject(new Error('svg'));
    const maxDim = Math.max(layout.W, layout.H, 1);
    const effScale = Math.min(scale, 8000 / maxDim);
    const url = URL.createObjectURL(new Blob([s], { type: 'image/svg+xml;charset=utf-8' }));
    return new Promise<string>((resolve, reject) => {
      const im = new Image();
      im.onload = () => {
        try {
          const cv = document.createElement('canvas');
          cv.width = Math.max(1, Math.round(layout.W * effScale));
          cv.height = Math.max(1, Math.round(layout.H * effScale));
          const ctx = cv.getContext('2d')!;
          ctx.fillStyle = '#ffffff';
          ctx.fillRect(0, 0, cv.width, cv.height);
          ctx.drawImage(im, 0, 0, cv.width, cv.height);
          resolve(mime === 'image/jpeg' ? cv.toDataURL(mime, quality) : cv.toDataURL(mime));
        } catch (err) {
          reject(err);
        } finally {
          URL.revokeObjectURL(url);
        }
      };
      im.onerror = () => { URL.revokeObjectURL(url); reject(new Error('render')); };
      im.src = url;
    });
  };

  const guardEmpty = (): boolean => {
    if (layout.empty) {
      showToast('Adicione pelo menos uma rota com equipamentos para exportar.', 'warning');
      return true;
    }
    return false;
  };

  const baixarPng = async () => {
    if (guardEmpty()) return;
    try {
      const data = await renderRasterDataUrl(2, 'image/png');
      const url = URL.createObjectURL(dataUriToBlob(data));
      download(url, `topologia_${slug(proj.titulo)}.png`, true);
      showToast('PNG em alta resolução (2x) baixado.', 'success');
    } catch {
      showToast('Falha ao gerar PNG.', 'error');
    }
  };

  const baixarSvg = () => {
    if (guardEmpty()) return;
    const s = serializeSvg();
    if (!s) return;
    const url = URL.createObjectURL(new Blob([s], { type: 'image/svg+xml;charset=utf-8' }));
    download(url, `topologia_${slug(proj.titulo)}.svg`, true);
    showToast('SVG vetorial baixado.', 'success');
  };

  const baixarPdf = async () => {
    if (guardEmpty()) return;
    try {
      // JPEG 2x qualidade 0.92 + compressão no PDF: ~50x menor que bitmap PNG cru, mantendo nitidez
      const data = await renderRasterDataUrl(2, 'image/jpeg', 0.92);
      const { jsPDF } = await import('jspdf'); // dependência já presente no package.json (chunk sob demanda)
      const landscape = layout.W >= layout.H;
      const pdf = new jsPDF({
        orientation: landscape ? 'landscape' : 'portrait',
        unit: 'px',
        format: [layout.W, layout.H],
        compress: true,
        hotfixes: ['px_scaling'],
      });
      pdf.addImage(data, 'JPEG', 0, 0, layout.W, layout.H, undefined, 'FAST');
      pdf.save(`topologia_${slug(proj.titulo)}.pdf`);
      showToast('PDF otimizado baixado (tamanho exato do mapa).', 'success');
    } catch {
      showToast('Falha ao gerar PDF.', 'error');
    }
  };

  /* roteadores nomeados para os selects de Origem / Destino (desambigua duplicados se houver) */
  const routerSelectOptions = useMemo(() => {
    const seen = new Map<string, number>();
    return proj.routers
      .filter((r) => r.nome.trim().length > 0)
      .map((r) => {
        const key = r.nome.trim().toLowerCase();
        const count = (seen.get(key) ?? 0) + 1;
        seen.set(key, count);
        return {
          id: r.id,
          label: count > 1 ? `${r.nome.trim()} (#${count})` : r.nome.trim(),
        };
      });
  }, [proj.routers]);

  const getSelectedRouterId = (rota: Rota, side: 'origem' | 'destino'): string => {
    const id = side === 'origem' ? rota.origemId : rota.destinoId;
    const nome = side === 'origem' ? rota.origem : rota.destino;
    const resolved = resolveRouteRouter(proj.routers, id, nome);
    return resolved ? resolved.id : '';
  };

  /* =========================================================== */
  /* RENDER                                                       */
  /* =========================================================== */
  return (
    <div className="topo-root">
      <h1 className="sr-only">Mapa de Topologia de Rede</h1>

      {/* Abas mobile (Editar / Diagrama): exibidas apenas em telas <= 980px */}
      <div className="topo-mobile-tabs" role="tablist" aria-label="Alternar entre formulário e diagrama">
        <button
          type="button"
          role="tab"
          aria-selected={mobileTab === 'editar'}
          className={`topo-mobile-tab ${mobileTab === 'editar' ? 'active' : ''}`}
          onClick={() => setMobileTab('editar')}
        >
          <i className="fas fa-sliders" aria-hidden="true" />
          <span>Editar ({proj.rotas.length} {proj.rotas.length === 1 ? 'rota' : 'rotas'})</span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={mobileTab === 'diagrama'}
          className={`topo-mobile-tab ${mobileTab === 'diagrama' ? 'active' : ''}`}
          onClick={() => setMobileTab('diagrama')}
        >
          <i className="fas fa-diagram-project" aria-hidden="true" />
          <span>Diagrama</span>
        </button>
      </div>

      <div className={`topo-layout topo-mobile-${mobileTab}`}>
        {/* ---------------- FORMULÁRIO ---------------- */}
        <div className="topo-form">
          <section className="topo-card" aria-labelledby="topo-sec-proj">
            <h2 id="topo-sec-proj"><i className="fas fa-heading" aria-hidden="true" /> Projeto</h2>
            <div className="form-group">
              <label htmlFor="topo-proj-titulo">Nome do projeto/rota (título do diagrama)</label>
              <input
                id="topo-proj-titulo"
                type="text"
                value={proj.titulo}
                onChange={(e) => setP({ titulo: e.target.value })}
                placeholder="Ex.: I-BR-SP-SST-S2B-HL4-01  BORACEIA"
              />
            </div>
            <div className="form-group">
              <label htmlFor="topo-logo-upload">Logotipo — o padrão Vivo aparece sempre, sem reenvio</label>
              <div className="topo-logo-row">
                <div className="topo-logo-preview" title={logoDataUri ? 'Logotipo atual (Vivo ou personalizado)' : 'Nenhum logotipo'}>
                  {logoDataUri ? (
                    <img src={logoDataUri} alt="Logotipo atual" />
                  ) : (
                    <span className="topo-logo-empty">—</span>
                  )}
                </div>
                <input
                  id="topo-logo-upload"
                  ref={fileInputLogoRef}
                  type="file"
                  accept="image/png,image/jpeg,image/svg+xml,image/webp"
                  style={{ display: 'none' }}
                  onChange={onLogoUpload}
                />
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => fileInputLogoRef.current?.click()}
                  title="Enviar outro logotipo (imagem salva neste dispositivo)"
                >
                  <i className="fas fa-upload" aria-hidden="true" />
                  <span>Enviar</span>
                </button>
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={restaurarLogo}
                  title="Restaurar o padrão Vivo (src/assets/logo-vivo.svg)"
                >
                  <i className="fas fa-rotate-left" aria-hidden="true" />
                  <span>Restaurar Vivo</span>
                </button>
              </div>
              <p className="topo-hint">
                O logo oficial da Vivo já vem <b>embutido no código</b> (<code>src/assets/logo-vivo.svg</code>) — funciona
                offline e é incluído em todas as exportações. Você pode enviar outro se precisar (salvo neste dispositivo).
              </p>
            </div>
          </section>

          <section className="topo-card" aria-labelledby="topo-sec-routers">
            <h2 id="topo-sec-routers"><i className="fas fa-server" aria-hidden="true" /> Roteadores / Switches</h2>
            {proj.routers.map((r, i) => {
              const isDup = duplicateRouterIds.has(r.id);
              const isEmpty = !r.nome.trim();
              const showEmptyWarn = isEmpty && (touchedRouters[r.id] || proj.routers.length > 1);
              const inputId = `topo-router-${r.id}`;
              const routerLabel = r.nome.trim() || `roteador ${i + 1}`;
              return (
                <div key={r.id} className="topo-router-item">
                  <div className="topo-mini-row">
                    <label htmlFor={inputId} className="sr-only">Nome do roteador {i + 1}</label>
                    <input
                      id={inputId}
                      type="text"
                      value={r.nome}
                      aria-invalid={isDup || showEmptyWarn}
                      className={isDup ? 'topo-input-error' : showEmptyWarn ? 'topo-input-warn' : undefined}
                      onChange={(e) => setRouter(r.id, e.target.value)}
                      onBlur={() => handleRouterBlur(r)}
                      placeholder="Nome (ex.: I-BR-SP-SST-S2B-HL4-01)"
                    />
                    <button
                      type="button"
                      className="topo-mini-btn"
                      title="Mover para cima"
                      aria-label={`Mover ${routerLabel} para cima`}
                      disabled={i === 0}
                      onClick={() => moveRouter(r.id, -1)}
                    >
                      <i className="fas fa-arrow-up" aria-hidden="true" />
                    </button>
                    <button
                      type="button"
                      className="topo-mini-btn"
                      title="Mover para baixo"
                      aria-label={`Mover ${routerLabel} para baixo`}
                      disabled={i === proj.routers.length - 1}
                      onClick={() => moveRouter(r.id, 1)}
                    >
                      <i className="fas fa-arrow-down" aria-hidden="true" />
                    </button>
                    <button
                      type="button"
                      className="topo-mini-btn danger"
                      title="Remover"
                      aria-label={`Remover ${routerLabel}`}
                      onClick={() => delRouter(r.id)}
                    >
                      <i className="fas fa-trash" aria-hidden="true" />
                    </button>
                  </div>
                  {isDup && (
                    <p className="topo-field-msg error" role="alert">
                      Nome repetido — use nomes únicos para evitar ambiguidade nas rotas.
                    </p>
                  )}
                  {!isDup && showEmptyWarn && (
                    <p className="topo-field-msg warn">
                      Informe um nome para que este roteador apareça nas listas de Origem e Destino.
                    </p>
                  )}
                </div>
              );
            })}
            <button type="button" className="btn btn-sm" onClick={addRouter}>
              <i className="fas fa-plus" aria-hidden="true" /> Adicionar roteador/switch
            </button>
          </section>

          <section className="topo-card" aria-labelledby="topo-sec-rotas">
            <h2 id="topo-sec-rotas"><i className="fas fa-route" aria-hidden="true" /> Rotas</h2>
            {proj.rotas.length === 0 && (
              <p className="topo-empty">Nenhuma rota — use &ldquo;+ Adicionar rota&rdquo; ou &ldquo;Carregar exemplo&rdquo;.</p>
            )}
            {proj.rotas.map((rota, ri) => {
              const rotaLabel = rota.nome.trim() ? `Rota ${ri + 1} (${rota.nome.trim()})` : `Rota ${ri + 1}`;
              const nomeId = `topo-rota-nome-${rota.id}`;
              const origId = `topo-rota-orig-${rota.id}`;
              const destId = `topo-rota-dest-${rota.id}`;
              const setaId = `topo-rota-seta-${rota.id}`;
              const boxOnId = `topo-rota-boxon-${rota.id}`;
              const boxTitId = `topo-rota-boxtit-${rota.id}`;
              const boxDescId = `topo-rota-boxdesc-${rota.id}`;
              const boxDetId = `topo-rota-boxdet-${rota.id}`;
              const hasAnyEquip = rota.equipamentos.some(equipTemConteudo);
              return (
                <div key={rota.id} className="topo-rota">
                  <div className="topo-rota-head">
                    <h3>Rota {ri + 1}{rota.nome ? ` · ${rota.nome}` : ''}</h3>
                    <span className="topo-mini-actions">
                      <button
                        type="button"
                        className="topo-mini-btn"
                        title="Mover para cima"
                        aria-label={`Mover ${rotaLabel} para cima`}
                        disabled={ri === 0}
                        onClick={() => moveRota(rota.id, -1)}
                      >
                        <i className="fas fa-arrow-up" aria-hidden="true" />
                      </button>
                      <button
                        type="button"
                        className="topo-mini-btn"
                        title="Mover para baixo"
                        aria-label={`Mover ${rotaLabel} para baixo`}
                        disabled={ri === proj.rotas.length - 1}
                        onClick={() => moveRota(rota.id, 1)}
                      >
                        <i className="fas fa-arrow-down" aria-hidden="true" />
                      </button>
                      <button
                        type="button"
                        className="topo-mini-btn danger"
                        title="Remover rota"
                        aria-label={`Remover ${rotaLabel}`}
                        onClick={() => delRota(rota.id)}
                      >
                        <i className="fas fa-trash" aria-hidden="true" />
                      </button>
                    </span>
                  </div>

                  <div className="form-group">
                    <label htmlFor={nomeId}>Nome da rota</label>
                    <input
                      id={nomeId}
                      type="text"
                      value={rota.nome}
                      onChange={(e) => setRota(rota.id, { nome: e.target.value })}
                      placeholder="Ex.: MRES.BC - SJC.RH GBE100 - 0001"
                    />
                  </div>
                  <div className="topo-2col">
                    <div className="form-group">
                      <label htmlFor={origId}>Origem (roteador)</label>
                      <select
                        id={origId}
                        value={getSelectedRouterId(rota, 'origem')}
                        onChange={(e) => setRotaEndpoint(rota.id, 'origem', e.target.value)}
                      >
                        <option value="">— selecione —</option>
                        {routerSelectOptions.map((opt) => (
                          <option key={opt.id} value={opt.id}>{opt.label}</option>
                        ))}
                      </select>
                    </div>
                    <div className="form-group">
                      <label htmlFor={destId}>Destino (roteador)</label>
                      <select
                        id={destId}
                        value={getSelectedRouterId(rota, 'destino')}
                        onChange={(e) => setRotaEndpoint(rota.id, 'destino', e.target.value)}
                      >
                        <option value="">— selecione —</option>
                        {routerSelectOptions.map((opt) => (
                          <option key={opt.id} value={opt.id}>{opt.label}</option>
                        ))}
                      </select>
                    </div>
                  </div>

                  <label className="topo-check" htmlFor={setaId}>
                    <input
                      id={setaId}
                      type="checkbox"
                      checked={rota.setaUltimoLink}
                      onChange={(e) => setRota(rota.id, { setaUltimoLink: e.target.checked })}
                    />
                    Seta no último link (apontando ao roteador)
                  </label>

                  <p className="topo-hint"><b>Equipamentos de transmissão — ordem: origem → destino</b></p>
                  {rota.equipamentos.map((eq, idx) => {
                    const eqEmpty = !equipTemConteudo(eq);
                    const eqLabel = eq.site.trim() || `equipamento ${idx + 1}`;
                    return (
                      <div key={idx} className={`topo-eq-row ${eqEmpty && hasAnyEquip ? 'topo-eq-empty' : ''}`}>
                        <input
                          id={`topo-eq-site-${rota.id}-${idx}`}
                          type="text"
                          value={eq.site}
                          placeholder="Site/Nome"
                          aria-label={`Rota ${ri + 1}, equipamento ${idx + 1}: Site ou nome`}
                          onChange={(e) => setEquip(rota.id, idx, { site: e.target.value })}
                        />
                        <input
                          id={`topo-eq-fab-${rota.id}-${idx}`}
                          type="text"
                          value={eq.fabricante}
                          placeholder="Fabricante/ID"
                          aria-label={`Rota ${ri + 1}, equipamento ${idx + 1}: Fabricante ou ID`}
                          onChange={(e) => setEquip(rota.id, idx, { fabricante: e.target.value })}
                        />
                        <input
                          id={`topo-eq-obs-${rota.id}-${idx}`}
                          type="text"
                          value={eq.obs}
                          placeholder="Observação (3ª linha, opcional)"
                          aria-label={`Rota ${ri + 1}, equipamento ${idx + 1}: Observação opcional`}
                          onChange={(e) => setEquip(rota.id, idx, { obs: e.target.value })}
                        />
                        <span className="topo-mini-actions">
                          <button
                            type="button"
                            className="topo-mini-btn"
                            title="Mover para cima"
                            aria-label={`Mover ${eqLabel} da rota ${ri + 1} para cima`}
                            disabled={idx === 0}
                            onClick={() => moveEquip(rota.id, idx, -1)}
                          >
                            <i className="fas fa-arrow-up" aria-hidden="true" />
                          </button>
                          <button
                            type="button"
                            className="topo-mini-btn"
                            title="Mover para baixo"
                            aria-label={`Mover ${eqLabel} da rota ${ri + 1} para baixo`}
                            disabled={idx === rota.equipamentos.length - 1}
                            onClick={() => moveEquip(rota.id, idx, 1)}
                          >
                            <i className="fas fa-arrow-down" aria-hidden="true" />
                          </button>
                          <button
                            type="button"
                            className="topo-mini-btn danger"
                            title="Remover"
                            aria-label={`Remover ${eqLabel} da rota ${ri + 1}`}
                            onClick={() => delEquip(rota.id, idx)}
                          >
                            <i className="fas fa-trash" aria-hidden="true" />
                          </button>
                        </span>
                        {eqEmpty && hasAnyEquip && (
                          <span className="topo-eq-empty-note">Linha vazia — não aparece no mapa</span>
                        )}
                      </div>
                    );
                  })}
                  <button type="button" className="btn btn-sm" onClick={() => addEquip(rota.id)}>
                    <i className="fas fa-plus" aria-hidden="true" /> Adicionar equipamento de transmissão
                  </button>

                  <div className="topo-caixa">
                    <label className="topo-check" htmlFor={boxOnId}>
                      <input
                        id={boxOnId}
                        type="checkbox"
                        checked={rota.caixa.enabled}
                        onChange={(e) => setRota(rota.id, { caixa: { ...rota.caixa, enabled: e.target.checked } })}
                      />
                      Mostrar caixa de informação da rota
                    </label>
                    {rota.caixa.enabled && (
                      <>
                        <div className="form-group">
                          <label htmlFor={boxTitId}>Título (vermelho/itálico/negrito)</label>
                          <input
                            id={boxTitId}
                            type="text"
                            value={rota.caixa.titulo}
                            placeholder="Ex.: MRES.BC - SJC.RH GBE100 - 0001"
                            onChange={(e) => setRota(rota.id, { caixa: { ...rota.caixa, titulo: e.target.value } })}
                          />
                        </div>
                        <div className="form-group">
                          <label htmlFor={boxDescId}>Descrição (Enter = nova linha)</label>
                          <textarea
                            id={boxDescId}
                            rows={2}
                            value={rota.caixa.desc}
                            onChange={(e) => setRota(rota.id, { caixa: { ...rota.caixa, desc: e.target.value } })}
                          />
                        </div>
                        <div className="form-group">
                          <label htmlFor={boxDetId}>Detalhes (Enter = nova linha)</label>
                          <textarea
                            id={boxDetId}
                            rows={4}
                            value={rota.caixa.detalhes}
                            onChange={(e) => setRota(rota.id, { caixa: { ...rota.caixa, detalhes: e.target.value } })}
                          />
                        </div>
                      </>
                    )}
                  </div>
                </div>
              );
            })}
            <button type="button" className="btn btn-primary btn-sm" onClick={addRota}>
              <i className="fas fa-plus" aria-hidden="true" /> Adicionar rota
            </button>
          </section>

          <section className="topo-card" aria-labelledby="topo-sec-acoes">
            <h2 id="topo-sec-acoes"><i className="fas fa-gear" aria-hidden="true" /> Ações</h2>
            <div className="topo-cloud-row">
              <span className={`topo-cloud ${cloudStatus}`} role="status">
                <i
                  aria-hidden="true"
                  className={
                    cloudStatus === 'cloud' ? 'fas fa-cloud'
                    : cloudStatus === 'saving' ? 'fas fa-cloud-upload-alt'
                    : cloudStatus === 'local' ? 'fas fa-laptop'
                    : 'fas fa-satellite-dish'
                  }
                />
                {cloudStatus === 'cloud' && 'Salvo no banco (nuvem)'}
                {cloudStatus === 'saving' && 'Salvando no banco…'}
                {cloudStatus === 'local' && 'Salvo apenas neste dispositivo'}
                {cloudStatus === 'checking' && 'Conectando ao banco…'}
              </span>
              {cloudStatus === 'local' && (
                <button
                  type="button"
                  className="topo-mini-btn"
                  title="Tentar conectar ao banco na nuvem"
                  aria-label="Tentar conectar ao banco na nuvem"
                  onClick={() => void connectCloud(true)}
                >
                  <i className="fas fa-rotate" aria-hidden="true" />
                </button>
              )}
            </div>
            {/* Inputs de arquivo ocultos (acionados via ref pelos botões reais) */}
            <input
              ref={fileInputJsonRef}
              type="file"
              accept=".json,application/json"
              aria-label="Importar arquivo JSON do projeto"
              style={{ display: 'none' }}
              onChange={importJson}
            />
            <input
              ref={fileInputCsvRef}
              type="file"
              accept=".csv,text/csv"
              aria-label="Importar arquivo CSV do projeto"
              style={{ display: 'none' }}
              onChange={importCsv}
            />

            <div className="topo-actions-grid">
              <button type="button" className="btn btn-sm" onClick={carregarExemplo}>
                <i className="fas fa-flask" aria-hidden="true" /> Carregar exemplo
              </button>
              <button type="button" className="btn btn-sm" onClick={novoProjeto}>
                <i className="fas fa-file" aria-hidden="true" /> Novo projeto
              </button>

              {lastArchived && (
                <button
                  type="button"
                  className="btn btn-sm topo-btn-full"
                  onClick={restaurarAnterior}
                  title={`Restaurar projeto substituído (${lastArchived.projeto.titulo || 'sem título'})`}
                >
                  <i className="fas fa-clock-rotate-left" aria-hidden="true" /> Restaurar projeto anterior
                </button>
              )}

              <button type="button" className="btn btn-sm" onClick={exportJson}>
                <i className="fas fa-file-export" aria-hidden="true" /> Exportar projeto
              </button>
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => fileInputJsonRef.current?.click()}
                title="Importar projeto a partir de arquivo JSON"
              >
                <i className="fas fa-file-import" aria-hidden="true" /> Importar projeto
              </button>

              <button
                type="button"
                className="btn btn-sm"
                onClick={exportCsv}
                title="Planilha com todos os roteadores, rotas, equipamentos e caixas — pode ser editada no Excel e reimportada"
              >
                <i className="fas fa-file-csv" aria-hidden="true" /> Exportar CSV
              </button>
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => fileInputCsvRef.current?.click()}
                title="Reconstrói o mapa a partir de um CSV exportado por esta ferramenta (redesenho 1:1)"
              >
                <i className="fas fa-file-arrow-up" aria-hidden="true" /> Importar CSV
              </button>

              <button type="button" className="btn btn-primary btn-sm" onClick={baixarPng}>
                <i className="fas fa-image" aria-hidden="true" /> Baixar PNG
              </button>
              <button type="button" className="btn btn-secondary btn-sm" onClick={baixarSvg}>
                <i className="fas fa-bezier-curve" aria-hidden="true" /> Baixar SVG
              </button>
              <button type="button" className="btn btn-secondary btn-sm topo-btn-full" onClick={baixarPdf}>
                <i className="fas fa-file-pdf" aria-hidden="true" /> Baixar PDF
              </button>
            </div>
            <p className="topo-hint">
              {cloudStatus === 'cloud' || cloudStatus === 'saving' ? (
                <>
                  Cada edição é salva automaticamente neste dispositivo e sincronizada no <b>banco de dados (nuvem)</b>.
                  &ldquo;Novo projeto&rdquo; preserva o logotipo e arquiva o projeto anterior.
                </>
              ) : (
                <>
                  As alterações são salvas automaticamente <b>neste dispositivo</b>. Para backup entre aparelhos, use{' '}
                  <b>Exportar projeto (.json)</b> ou <b>Exportar CSV</b>. &ldquo;Novo projeto&rdquo; nunca apaga o logotipo.
                </>
              )}
            </p>
          </section>
        </div>

        {/* ---------------- PRÉVIA ---------------- */}
        <div className="topo-preview">
          <div className="topo-zoombar" role="toolbar" aria-label="Controles de visualização do diagrama">
            <button
              type="button"
              className="topo-mini-btn"
              title="Reduzir zoom"
              aria-label="Reduzir zoom"
              onClick={() => stepZoom(-1)}
            >
              <i className="fas fa-minus" aria-hidden="true" />
            </button>
            <span className="topo-zoom-val" aria-live="polite">{Math.round(zoom * 100)}%</span>
            <button
              type="button"
              className="topo-mini-btn"
              title="Ampliar zoom"
              aria-label="Ampliar zoom"
              onClick={() => stepZoom(1)}
            >
              <i className="fas fa-plus" aria-hidden="true" />
            </button>
            <button
              type="button"
              className="topo-mini-btn"
              title="Zoom em tamanho real (100%)"
              aria-label="Zoom 100%"
              onClick={() => applyManualZoom(1)}
            >
              100%
            </button>
            <button
              type="button"
              className="topo-mini-btn"
              title="Ajustar à tela"
              aria-label="Ajustar diagrama à tela"
              onClick={fitToScreen}
            >
              <i className="fas fa-expand" aria-hidden="true" />
            </button>
            <span className="topo-size" title="Dica: arraste para navegar e use Ctrl + roda do mouse para zoom">
              {layout.W} × {layout.H} px
            </span>
          </div>
          <div
            className={`topo-viewport ${isPanning ? 'is-panning' : ''}`}
            ref={viewRef}
            onMouseDown={onViewportMouseDown}
          >
            <div style={{ width: layout.W * zoom, height: layout.H * zoom, margin: '0 auto' }}>
              <div style={{ transform: `scale(${zoom})`, transformOrigin: '0 0', width: layout.W, height: layout.H }}>
                <TopoSvg layout={layout} logo={logoDataUri} svgRef={svgRef} />
              </div>
            </div>
          </div>
        </div>
      </div>

      <ConfirmDialog
        open={Boolean(confirmState)}
        title={confirmState?.title ?? ''}
        message={confirmState?.message ?? ''}
        confirmLabel={confirmState?.confirmLabel ?? 'Confirmar'}
        danger={confirmState?.danger}
        onConfirm={() => confirmState?.onConfirm()}
        onCancel={() => setConfirmState(null)}
      />
    </div>
  );
};

/* ========================= SVG (prévia + base das exportações) ========================= */

const TopoSvg: React.FC<{
  layout: Layout;
  logo: string;
  svgRef: React.Ref<SVGSVGElement>;
}> = ({ layout: ly, logo, svgRef }) => (
  <svg
    ref={svgRef}
    width={ly.W}
    height={ly.H}
    viewBox={`0 0 ${ly.W} ${ly.H}`}
    className="topo-svg"
    role="img"
    aria-labelledby="topo-svg-title topo-svg-desc"
  >
    <title id="topo-svg-title">{ly.title.trim() || 'Mapa de topologia de rede'}</title>
    <desc id="topo-svg-desc">{ly.summary}</desc>

    <defs>
      {ROUTE_COLORS.map((col, ci) => (
        <marker
          key={`mk${ci}`}
          id={`topoArrow_${ci}`}
          markerWidth="12"
          markerHeight="10"
          refX="10.5"
          refY="5"
          orient="auto"
          markerUnits="userSpaceOnUse"
        >
          <path d="M0,0 L12,5 L0,10 Z" fill={col} />
        </marker>
      ))}
      <linearGradient id="topoLilac" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stopColor="#d6c9ee" />
        <stop offset="50%" stopColor="#b9a8e0" />
        <stop offset="100%" stopColor="#a99bd6" />
      </linearGradient>
      <linearGradient id="topoGreen" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stopColor="#9bc58a" />
        <stop offset="45%" stopColor="#cfe8c2" />
        <stop offset="100%" stopColor="#9bc58a" />
      </linearGradient>
      <linearGradient id="topoBox" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stopColor="#f5f5f7" />
        <stop offset="40%" stopColor="#e0e2e6" />
        <stop offset="100%" stopColor="#c7c9cd" />
      </linearGradient>
    </defs>

    <rect x={0} y={0} width={ly.W} height={ly.H} fill="#ffffff" />

    {/* Logotipo: data URI embutido — garante presença em PNG/SVG/PDF */}
    {logo ? (
      <image href={logo} x={LOGO_X} y={MARGIN - 30} width={LOGO_W} height={59} preserveAspectRatio="xMidYMid meet" />
    ) : null}

    {/* Título do projeto (centralizado na área livre, nunca sobrepõe o logotipo) */}
    {ly.titleLines.length > 0 ? (
      <g>
        <title>{ly.title}</title>
        {ly.titleLines.map((line, k) => (
          <text
            key={`ttl_${k}`}
            x={ly.titleX}
            y={ly.titleY0 + k * 32}
            textAnchor="middle"
            fontFamily="Arial, sans-serif"
            fontSize={26}
            fontWeight={700}
            fill="#1b2237"
          >
            {line}
          </text>
        ))}
      </g>
    ) : null}

    {/* ligações nó→nó (retas e cotovelos ortogonais em corredor limpo) */}
    {ly.nodeLinks.map((l, i) => (
      <polyline
        key={`nl${i}`}
        points={l.pts.map((pt) => `${Math.round(pt[0])},${Math.round(pt[1])}`).join(' ')}
        fill="none"
        stroke={l.color}
        strokeWidth={1.8}
        strokeLinejoin="round"
        strokeLinecap="round"
      />
    ))}

    {/* links roteador ↔ nó (pontos distribuídos e seta opcional na cor da rota) */}
    {ly.routerLinks.map((l, i) => (
      <line
        key={`rl${i}`}
        x1={l.x1}
        y1={l.y1}
        x2={l.x2}
        y2={l.y2}
        stroke={l.color}
        strokeWidth={1.8}
        markerEnd={l.arrow ? `url(#topoArrow_${l.colorIdx})` : undefined}
      />
    ))}

    {/* caixas de informação (posições idênticas à medição em measureInfoBox) */}
    {ly.bands.map((band, bi) =>
      band.box ? (
        <g key={`box${bi}`}>
          {band.box.info.titulo ? <title>{band.box.info.titulo}</title> : null}
          <rect x={band.box.x} y={band.box.y} width={band.box.w} height={band.box.h} rx={4}
                fill="url(#topoBox)" stroke="#9a9ea6" strokeWidth={1} />
          <rect x={band.box.x + 26} y={band.box.y + 8} width={2} height={band.box.h - 16}
                fill={band.color} opacity={0.65} />
          {band.box.titleL.map((l, k) => (
            <text
              key={`bt${k}`}
              x={band.box!.x + 42}
              y={band.box!.y + 28 + k * 19}
              fontFamily="Arial, sans-serif"
              fontSize={13.5}
              fontStyle="italic"
              fontWeight={700}
              fill="#c81e1e"
            >
              {l}
            </text>
          ))}
          {band.box.descL.map((l, k) => (
            <text key={`dsc${k}`} x={band.box!.x + 42} y={band.box!.y + band.box!.descY0 + k * 16}
                  fontFamily="Arial, sans-serif" fontSize={12.5} fontStyle="italic" fontWeight={600} fill="#242c3c">
              {l}
            </text>
          ))}
          <line
            x1={band.box.x + 42} y1={band.box.y + band.box.sepY}
            x2={band.box.x + band.box.w - 42} y2={band.box.y + band.box.sepY}
            stroke="#454c5a" strokeWidth={2} strokeDasharray="9 5"
          />
          {band.box.detL.map((l, k) => (
            <text key={`det${k}`} x={band.box!.x + 42} y={band.box!.y + band.box!.detY0 + k * 15.5}
                  fontFamily="Arial, sans-serif" fontSize={12} fontWeight={700} fill="#1e2534">
              {l}
            </text>
          ))}
        </g>
      ) : null
    )}

    {/* nós de transmissão (lilás) */}
    {ly.bands.map((band, bi) =>
      band.seq.map((n, i) => {
        const line2Idx = n.lines1.length;
        const line3Idx = n.lines1.length + (n.line2 ? 1 : 0);
        return (
          <g key={`nd${bi}_${i}`}>
            {n.fullLabel ? <title>{n.fullLabel}</title> : null}
            <rect x={n.x} y={n.y} width={n.w} height={n.h} rx={Math.min(17, n.h / 2)}
                  fill={LILAC_FILL} stroke={LILAC_EDGE} strokeWidth={1.4} />
            {n.lines1.map((l, k) => (
              <text key={`t1${k}`} x={n.x + n.w / 2} y={n.y + 20 + k * 17} textAnchor="middle"
                    fontFamily="Arial, sans-serif" fontSize={13} fontWeight={700} fill="#231736">
                {l}
              </text>
            ))}
            {n.line2 ? (
              <text x={n.x + n.w / 2} y={n.y + 20 + line2Idx * 17} textAnchor="middle"
                    fontFamily="Arial, sans-serif" fontSize={12} fill="#231736">
                {n.line2}
              </text>
            ) : null}
            {n.line3 ? (
              <text x={n.x + n.w / 2} y={n.y + 20 + line3Idx * 17} textAnchor="middle"
                    fontFamily="Arial, sans-serif" fontSize={11} fontStyle="italic" fontWeight={600} fill="#3a2c55">
                {n.line3}
              </text>
            ) : null}
          </g>
        );
      })
    )}

    {/* roteadores / switches (verde) */}
    {ly.routers.map((r, i) => (
      <g key={`rt${i}`}>
        <title>{r.nome}</title>
        <rect x={r.x} y={r.y} width={r.w} height={r.h} rx={Math.min(24, r.h / 2)}
              fill={GREEN_FILL} stroke={GREEN_EDGE} strokeWidth={2} />
        {r.lines1.map((l, k) => (
          <text key={`rtt${k}`}
                x={r.x + r.w / 2}
                y={r.y + r.h / 2 + 6 + (k - (r.lines1.length - 1) / 2) * 20}
                textAnchor="middle"
                fontFamily="Arial, sans-serif" fontSize={16} fontWeight={700} fill="#182a12">
            {l}
          </text>
        ))}
      </g>
    ))}

    {/* estado vazio */}
    {ly.empty ? (
      <text x={ly.W / 2} y={ly.H / 2} textAnchor="middle"
            fontFamily="Arial, sans-serif" fontSize={18} fill="#8a93a5">
        Adicione uma rota para gerar o mapa
      </text>
    ) : null}
  </svg>
);

export default TopologiaTab;
