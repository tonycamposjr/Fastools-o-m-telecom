import React, { useEffect, useMemo, useState } from 'react';
import type { ToolDef } from '../types';
import { applyMotionPref, readMotionPref, type MotionPref } from '../lib/motion';

export type Skin = 'neumorphism' | 'bauhaus' | 'industrial';

export const SKIN_LABELS: Record<Skin, string> = {
  neumorphism: 'Neumorphism',
  bauhaus: 'Bauhaus',
  industrial: 'Industrial',
};

const TOOL_CODES: Record<string, string> = {
  topologia: 'TOP-01',
  otdr: 'OTDR-02',
  tabela: 'ATT-03',
  kml: 'NAV-04',
  nsap: 'NSAP-05',
  equipamentos: 'EQP-06',
  calculadora: 'OPT-07',
  ta: 'TA-08',
  carimbo: 'FBR-09',
  datacom: 'CLI-10',
  clientes: 'FLD-11',
  rotas_hl4: 'RTE-12',
  admin: 'ADM-13',
};
type Theme = 'light' | 'dark';
type Filter = 'all' | 'fav' | 'recent';
type DialogKind = 'settings' | 'about' | null;

interface UsageInfo {
  count: number;
  last: number;
}

interface Props {
  tools: ToolDef[];
  favorites: string[];
  usage: Record<string, UsageInfo>;
  isOnline: boolean;
  isAdmin: boolean;
  version: string;
  buildTime: string;
  skin: Skin;
  theme: Theme;
  onSkin: (s: Skin) => void;
  onToggleTheme: () => void;
  onOpenTool: (id: string) => void;
  onToggleFav: (id: string) => void;
}

/** Descrições curtas exibidas nos cartões (as longas continuam nos tooltips/aria-label). */
const TAGLINES: Record<string, string> = {
  otdr: 'Análise de traços e eventos em arquivos .SOR.',
  topologia: 'Diagramas e arquitetura de rede.',
  tabela: 'Referência técnica para enlaces.',
  carimbo: 'Registro e identificação de fibras.',
  calculadora: 'Orçamento de potência e enlaces.',
  nsap: 'Conversão e endereçamento entre padrões.',
  datacom: 'Templates CLI para switches Datacom.',
  clientes: 'Chamados, vistorias e histórico local.',
  ta: 'Termos de atendimento e ativações.',
  rotas_hl4: 'Mapas e rotas HL4 em PNG.',
  equipamentos: 'Catálogo de ~21.600 itens de telecom.',
  kml: 'Arquivos KML e navegação no Maps.',
};

/* ---------- Arte do topo (SVG inline, sem imagens externas) ---------- */

/** Torre treliçada — usada nas duas artes. */
function Tower({ x, y, h, w }: { x: number; y: number; h: number; w: number }) {
  const rows = 9;
  const lines: React.ReactElement[] = [];
  for (let i = 0; i < rows; i++) {
    const t0 = i / rows;
    const t1 = (i + 1) / rows;
    const y0 = y + h * t0;
    const y1 = y + h * t1;
    const hw0 = (w / 2) * (0.12 + 0.88 * t0);
    const hw1 = (w / 2) * (0.12 + 0.88 * t1);
    lines.push(
      <line key={`h${i}`} x1={x - hw1} y1={y1} x2={x + hw1} y2={y1} />,
      <line key={`a${i}`} x1={x - hw0} y1={y0} x2={x + hw1} y2={y1} />,
      <line key={`b${i}`} x1={x + hw0} y1={y0} x2={x - hw1} y2={y1} />,
    );
  }
  const hwTop = (w / 2) * 0.12;
  const hwBot = w / 2;
  return (
    <g className="fx-tower">
      <line x1={x - hwTop} y1={y} x2={x - hwBot} y2={y + h} strokeWidth="3" />
      <line x1={x + hwTop} y1={y} x2={x + hwBot} y2={y + h} strokeWidth="3" />
      {lines}
      <line x1={x} y1={y - 26} x2={x} y2={y} strokeWidth="2.5" />
      {[0.1, 0.24, 0.38].map((t) => (
        <g key={t}>
          <rect x={x - 22} y={y + h * t - 7} width="9" height="22" rx="1.5" className="fx-tower-panel" />
          <rect x={x + 13} y={y + h * t - 7} width="9" height="22" rx="1.5" className="fx-tower-panel" />
        </g>
      ))}
    </g>
  );
}

function ArtBauhaus() {
  return (
    <svg className="fx-art fx-art--bauhaus" viewBox="0 0 730 175" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
      <rect width="730" height="175" fill="#1d2431" />
      <rect x="0" y="0" width="205" height="84" fill="#6f7886" />
      <path d="M0 175 V132 A66 66 0 0 1 66 84 H205 V175Z" fill="#1d2431" />
      <rect x="205" y="0" width="318" height="175" fill="#e6e0d2" />
      <circle cx="262" cy="114" r="77" fill="#f2b21b" />
      <rect x="523" y="64" width="207" height="111" fill="#d93a2b" />
      <path d="M730 175 V114 A66 66 0 0 0 664 175Z" fill="#1d2431" />
      <circle cx="140" cy="156" r="126" fill="none" stroke="rgba(255,255,255,0.55)" strokeWidth="1.5" />
      <g stroke="#1b1f27" fill="none" strokeLinecap="round">
        <Tower x={405} y={28} h={147} w={90} />
      </g>
    </svg>
  );
}

function ArtIndustrial() {
  const vGrid = [320, 360, 400, 440, 480, 520, 560, 600, 640, 680, 720];
  const hGrid = [24, 54, 84, 114, 144];
  return (
    <svg className="fx-art fx-art--industrial" viewBox="0 0 760 175" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
      {/* Grade de engenharia sutil */}
      <g stroke="var(--ind-art-grid)" strokeWidth="1" fill="none">
        {vGrid.map((x) => (
          <line key={`vg${x}`} x1={x} y1="0" x2={x} y2="175" />
        ))}
        {hGrid.map((y) => (
          <line key={`hg${y}`} x1="280" y1={y} x2="760" y2={y} />
        ))}
      </g>

      {/* Moldura e cantos CAD */}
      <g stroke="var(--ind-art-line)" strokeWidth="1.2" fill="none">
        <path d="M292 22 V10 H306 M292 153 V165 H306" />
        {/* Cruzes de coordenada */}
        <path d="M352 46 h12 M358 40 v12" />
        <path d="M402 122 h10 M407 117 v10" />
        <path d="M622 36 h10 M627 31 v10" />
      </g>

      {/* Círculos concêntricos de azimute / radar */}
      <g stroke="var(--ind-art-line)" fill="none">
        <line x1="330" y1="92" x2="530" y2="92" strokeWidth="1" />
        <line x1="430" y1="10" x2="430" y2="170" strokeWidth="1" />
        <line x1="348" y1="28" x2="508" y2="154" strokeWidth="0.9" strokeDasharray="4 4" />
        <circle cx="430" cy="92" r="24" strokeWidth="1.2" />
        <circle cx="430" cy="92" r="48" strokeWidth="1.1" />
        <circle cx="430" cy="92" r="74" strokeWidth="1.2" />
        <path d="M342 74 A92 92 0 0 1 464 8" strokeWidth="1.3" strokeDasharray="6 4" />
        <circle cx="430" cy="92" r="3" fill="var(--ind-art-accent)" stroke="none" />
      </g>

      {/* Torre treliçada e arcos de irradiação */}
      <g stroke="var(--ind-art-strong)" fill="none" strokeLinecap="round">
        <Tower x={545} y={24} h={151} w={62} />
      </g>
      <g stroke="var(--ind-art-line)" strokeWidth="1.4" fill="none" strokeLinecap="round">
        <path d="M524 12 A26 26 0 0 0 524 44" />
        <path d="M515 4 A38 38 0 0 0 515 52" />
        <path d="M566 12 A26 26 0 0 1 566 44" />
        <path d="M575 4 A38 38 0 0 1 575 52" />
      </g>

      {/* Mini gráfico de diagnóstico de enlace (canto inferior direito) */}
      <g>
        <rect x="635" y="96" width="104" height="62" fill="none" stroke="var(--ind-art-line)" strokeWidth="1" />
        <g stroke="var(--ind-art-grid)" strokeWidth="0.8">
          <line x1="635" y1="116" x2="739" y2="116" />
          <line x1="635" y1="136" x2="739" y2="136" />
          <line x1="661" y1="96" x2="661" y2="158" />
          <line x1="687" y1="96" x2="687" y2="158" />
          <line x1="713" y1="96" x2="713" y2="158" />
        </g>
        <polyline
          points="638,148 656,128 674,138 692,110 710,124 735,104"
          fill="none"
          stroke="var(--ind-art-strong)"
          strokeWidth="1.8"
          strokeLinejoin="round"
        />
        <polyline
          points="638,152 662,140 684,146 706,126 735,120"
          fill="none"
          stroke="var(--ind-art-accent)"
          strokeWidth="1.3"
          strokeDasharray="3 3"
        />
      </g>
    </svg>
  );
}

function ArtNeumorphism() {
  return (
    <svg className="fx-art fx-art--neumorphism" viewBox="0 0 760 175" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
      <defs>
        <filter id="nmRelief" x="-20%" y="-20%" width="140%" height="140%">
          <feDropShadow dx="6" dy="6" stdDeviation="7" floodColor="var(--nm-svg-dark, #0f1218)" floodOpacity="0.55" />
          <feDropShadow dx="-5" dy="-5" stdDeviation="7" floodColor="var(--nm-svg-light, #2d3546)" floodOpacity="0.65" />
        </filter>
        <linearGradient id="nmPulse" x1="0" y1="0" x2="1" y2="0">
          <stop offset="0" stopColor="var(--accent, #6366f1)" stopOpacity="0.08" />
          <stop offset="0.55" stopColor="var(--accent, #6366f1)" stopOpacity="0.65" />
          <stop offset="1" stopColor="#38bdf8" stopOpacity="0.85" />
        </linearGradient>
      </defs>
      {/* Ondas concêntricas em baixo-relevo */}
      <g filter="url(#nmRelief)">
        <circle cx="590" cy="88" r="142" fill="var(--fx-surface, #1e232d)" />
        <circle cx="590" cy="88" r="102" fill="var(--fx-surface, #1e232d)" />
        <circle cx="590" cy="88" r="64" fill="var(--fx-surface, #1e232d)" />
      </g>
      {/* Traço óptico suave */}
      <path
        d="M 330 128 C 390 128, 415 58, 465 58 C 505 58, 520 106, 565 92 C 610 78, 640 42, 745 48"
        fill="none"
        stroke="url(#nmPulse)"
        strokeWidth="3.2"
        strokeLinecap="round"
      />
      {/* Torre em linhas suaves no centro dos anéis */}
      <g stroke="var(--accent, #818cf8)" fill="none" strokeLinecap="round" opacity="0.55">
        <Tower x={590} y={32} h={132} w={74} />
      </g>
      <circle cx="590" cy="28" r="4.5" fill="var(--accent, #818cf8)" />
    </svg>
  );
}

/* ---------- Componente principal ---------- */

function formatNow(d: Date) {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${p(d.getDate())}/${p(d.getMonth() + 1)}/${d.getFullYear()} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

export default function SkinDashboard(props: Props) {
  const {
    tools, favorites, usage, isOnline, isAdmin, version, buildTime, skin, theme,
    onSkin, onToggleTheme, onOpenTool, onToggleFav,
  } = props;

  const [filter, setFilter] = useState<Filter>('all');
  const [dialog, setDialog] = useState<DialogKind>(null);
  const [now, setNow] = useState(() => new Date());
  const [motion, setMotion] = useState<MotionPref>(readMotionPref);

  const changeMotion = (m: MotionPref) => {
    setMotion(m);
    applyMotionPref(m);
  };

  useEffect(() => {
    const id = window.setInterval(() => setNow(new Date()), 30_000);
    return () => window.clearInterval(id);
  }, []);

  useEffect(() => {
    if (!dialog) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setDialog(null);
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [dialog]);

  const visible = useMemo(() => {
    if (filter === 'fav') return tools.filter((t) => favorites.includes(t.id));
    if (filter === 'recent') {
      return tools
        .filter((t) => (usage[t.id]?.count ?? 0) > 0)
        .sort((a, b) => (usage[b.id]?.last ?? 0) - (usage[a.id]?.last ?? 0));
    }
    return tools;
  }, [filter, tools, favorites, usage]);

  const navItems: { id: string; label: string; icon: string; active: boolean; onClick: () => void }[] = [
    { id: 'home', label: 'Início', icon: 'fa-table-cells-large', active: filter === 'all', onClick: () => setFilter('all') },
    { id: 'fav', label: 'Favoritos', icon: 'fa-star', active: filter === 'fav', onClick: () => setFilter('fav') },
    { id: 'recent', label: 'Histórico', icon: 'fa-clock', active: filter === 'recent', onClick: () => setFilter('recent') },
    { id: 'settings', label: 'Configurações', icon: 'fa-gear', active: false, onClick: () => setDialog('settings') },
    { id: 'about', label: 'Sobre', icon: 'fa-circle-info', active: false, onClick: () => setDialog('about') },
  ];

  const emptyMsg =
    filter === 'fav'
      ? 'Nenhuma ferramenta favorita ainda. Use a estrela em um cartão para fixá-la aqui.'
      : 'Você ainda não abriu nenhuma ferramenta neste dispositivo.';

  return (
    <div className="fx-dash">
      {/* ===== Barra lateral ===== */}
      <aside className="fx-side" aria-label="Navegação do painel">
        <div className="fx-brand">
          <div className="fx-nm-orb fx-only-neumorphism" aria-hidden="true">
            <i className="fas fa-network-wired"></i>
          </div>
          <i className="fas fa-signal fx-brand-icon fx-only-bauhaus" aria-hidden="true"></i>
          <i className="fas fa-tower-broadcast fx-brand-icon fx-only-industrial" aria-hidden="true"></i>
          <span>Central de Campo</span>
          <small className="fx-brand-sub fx-only-neumorphism">Rede &amp; OTDR · Soft UI</small>
          <small className="fx-ind-brand-meta fx-only-industrial">
            FIELD OPS // WEB-UI<br />v{version}
          </small>
        </div>

        <nav className="fx-nav">
          {navItems.map((n, idx) => (
            <button
              key={n.id}
              type="button"
              className={`fx-nav-item ${n.active ? 'active' : ''}`}
              aria-current={n.active ? 'page' : undefined}
              onClick={n.onClick}
            >
              <i className={`fas ${n.icon}`} aria-hidden="true"></i>
              <span>{n.label}</span>
              <span className="fx-ind-num fx-only-industrial" aria-hidden="true">
                {String(idx + 1).padStart(2, '0')}
              </span>
            </button>
          ))}
        </nav>

        <div className="fx-side-foot fx-ind-foot fx-only-industrial">
          <span>[SYS.STATUS: NOMINAL]</span>
          <span>[OP-NET: {isOnline ? 'ONLINE' : 'LOCAL'}]</span>
        </div>
        <div className="fx-side-foot fx-nm-foot fx-only-neumorphism">
          <span className="fx-nm-badge">
            <span className={`fx-dot ${isOnline ? '' : 'off'}`}></span>
            {isOnline ? 'Online' : 'Local'} · v{version}
          </span>
        </div>
        <div className="fx-side-shapes fx-only-bauhaus" aria-hidden="true"><i></i><i></i></div>
      </aside>

      {/* ===== Conteúdo ===== */}
      <div className="fx-main">
        {/* Hero */}
        <header className="fx-hero">
          <div className="fx-hero-art">
            <ArtNeumorphism />
            <ArtBauhaus />
            <ArtIndustrial />
          </div>
          <div className="fx-hero-copy">
            <span className="fx-flags fx-only-bauhaus" aria-hidden="true"><i></i><i></i></span>
            <span className="fx-ind-flags fx-only-industrial" aria-hidden="true"><i></i><i></i></span>
            <span className="fx-nm-kicker fx-only-neumorphism">
              <i className="fas fa-wave-square" aria-hidden="true"></i> Operação &amp; Diagnóstico Óptico
            </span>
            <h2>Painel de<br />Ferramentas de Campo</h2>
            <p>Soluções integradas para operações e diagnóstico de redes.</p>
          </div>
          <div className="fx-ind-hud fx-only-industrial">
            <div className="fx-pill fx-ind-pill">
              <span className={`fx-dot ${isOnline ? '' : 'off'}`}></span>
              {isOnline ? 'Sistema Online' : 'Modo Local'}
              <em>v{version}</em>
            </div>
            <div className="fx-ind-hud-meta" aria-hidden="true">
              {isOnline ? '[NET: 100%] [MODE: OPS] [SYS_OK]' : '[NET: LOCAL] [CACHE: OK] [SYS_OK]'}
            </div>
          </div>
          <div className="fx-pill fx-only-bauhaus">
            <span className={`fx-dot ${isOnline ? '' : 'off'}`}></span>
            {isOnline ? 'Sistema Online' : 'Modo Local'}
            <em>v{version}</em>
          </div>
          <div className="fx-pill fx-nm-pill fx-only-neumorphism">
            <span className={`fx-dot ${isOnline ? '' : 'off'}`}></span>
            {isOnline ? 'Sistema Online' : 'Modo Local'}
            <em>v{version}</em>
          </div>
        </header>

        {/* Ferramentas */}
        <section aria-labelledby="fx-tools-label">
          <h3 className="fx-label" id="fx-tools-label">
            <span className="fx-nm-label-icon fx-only-neumorphism" aria-hidden="true">
              <i className="fas fa-compass-drafting"></i>
            </span>
            <span>Ferramentas técnicas</span>
            <span className="fx-ind-sec-meta fx-only-industrial" aria-hidden="true">
              [MÓDULOS OPERACIONAIS // 01-{String(visible.length).padStart(2, '0')}]
            </span>
          </h3>

          {visible.length === 0 && !isAdmin ? (
            <p className="fx-empty">{emptyMsg}</p>
          ) : (
            <div className="fx-grid" role="list" aria-label="Ferramentas disponíveis">
              {visible.map((tool) => {
                const fav = favorites.includes(tool.id);
                return (
                  <div
                    key={tool.id}
                    className="fx-card"
                    data-tool={tool.id}
                    style={{ '--tool-accent': tool.color, '--tool-rgb': tool.colorRgb } as React.CSSProperties}
                    role="listitem"
                    tabIndex={0}
                    aria-label={`${tool.name}. ${tool.desc}`}
                    title={tool.desc}
                    onClick={() => onOpenTool(tool.id)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        onOpenTool(tool.id);
                      }
                    }}
                  >
                    <span className="fx-ind-code fx-only-industrial" aria-hidden="true">
                      <span className="fx-ind-plus">+</span> [{TOOL_CODES[tool.id] ?? 'MOD-00'}]
                    </span>
                    <div className="fx-card-icon">
                      <i className={`fas ${tool.icon}`} aria-hidden="true"></i>
                    </div>
                    <div className="fx-card-copy">
                      <b>{tool.short === 'OTDR' ? 'Leitor OTDR' : tool.name}</b>
                      <span>{TAGLINES[tool.id] ?? tool.desc}</span>
                    </div>
                    <button
                      type="button"
                      className={`fx-fav ${fav ? 'on' : ''}`}
                      onClick={(e) => { e.stopPropagation(); onToggleFav(tool.id); }}
                      aria-label={fav ? `Remover ${tool.name} dos favoritos` : `Fixar ${tool.name} nos favoritos`}
                      title={fav ? 'Remover dos favoritos' : 'Fixar nos favoritos'}
                    >
                      <i className={fav ? 'fas fa-star' : 'far fa-star'}></i>
                    </button>
                    <span className="fx-go" aria-hidden="true"><i className="fas fa-arrow-right"></i></span>
                  </div>
                );
              })}
              {isAdmin && filter === 'all' && (
                <div
                  className="fx-card"
                  role="listitem"
                  tabIndex={0}
                  onClick={() => onOpenTool('admin')}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      onOpenTool('admin');
                    }
                  }}
                >
                  <span className="fx-ind-code fx-only-industrial" aria-hidden="true">
                    <span className="fx-ind-plus">+</span> [{TOOL_CODES.admin}]
                  </span>
                  <div className="fx-card-icon"><i className="fas fa-user-shield" aria-hidden="true"></i></div>
                  <div className="fx-card-copy">
                    <b>Painel do Administrador</b>
                    <span>Usuários, dados, arquivos e logs.</span>
                  </div>
                  <span className="fx-go" aria-hidden="true"><i className="fas fa-arrow-right"></i></span>
                </div>
              )}
            </div>
          )}
        </section>

        {/* Sistemas integrados */}
        <section aria-labelledby="fx-sys-label">
          <h3 className="fx-label fx-label--blue" id="fx-sys-label">
            <span className="fx-nm-label-icon fx-only-neumorphism" aria-hidden="true">
              <i className="fas fa-layer-group"></i>
            </span>
            <span>Sistemas integrados</span>
            <span className="fx-ind-sec-meta fx-only-industrial" aria-hidden="true">
              [FIELD-CORE // v{version}]
            </span>
          </h3>
          <div className="fx-systems">
            <div className="fx-info">
              <i className="fas fa-circle-info" aria-hidden="true"></i>
              <div>
                <b>Central de Campo</b>
                <span>Ferramentas essenciais para o técnico de campo, com acesso rápido e seguro.</span>
              </div>
              <span className="fx-ind-sys-tag fx-only-industrial" aria-hidden="true">
                {isOnline ? '[FIELD-CORE // AUTHENTICATED]' : '[FIELD-CORE // LOCAL-OPS]'}
              </span>
            </div>
          </div>
        </section>

        {/* Barra de status */}
        <footer className="fx-status">
          <span className="fx-status-l">
            <i className="fas fa-signal" aria-hidden="true"></i> Rede Corporativa
            <span className="fx-sep" aria-hidden="true"></span>
            Operações de Campo
          </span>
          <span className="fx-status-r">
            <span><i className="far fa-clock" aria-hidden="true"></i> {formatNow(now)}</span>
            <span className="fx-sep" aria-hidden="true"></span>
            <span className={`fx-conn ${isOnline ? '' : 'off'}`}>
              <i className={`fas ${isOnline ? 'fa-shield-halved' : 'fa-plug-circle-xmark'}`} aria-hidden="true"></i>{' '}
              {isOnline ? 'Conectado' : 'Offline'}
            </span>
          </span>
        </footer>
      </div>

      {/* ===== Diálogos (Configurações / Sobre) ===== */}
      {dialog && (
        <div className="fx-overlay" onClick={() => setDialog(null)}>
          <div className="fx-dialog" role="dialog" aria-modal="true" aria-label={dialog === 'settings' ? 'Configurações' : 'Sobre'} onClick={(e) => e.stopPropagation()}>
            {dialog === 'settings' ? (
              <>
                <h4>Aparência</h4>
                <p className="fx-dialog-sub">Estilo visual</p>
                <div className="fx-seg" role="radiogroup" aria-label="Estilo visual">
                  <button type="button" role="radio" aria-checked={skin === 'neumorphism'} className={skin === 'neumorphism' ? 'on' : ''} onClick={() => onSkin('neumorphism')}>Neumorphism</button>
                  <button type="button" role="radio" aria-checked={skin === 'bauhaus'} className={skin === 'bauhaus' ? 'on' : ''} onClick={() => onSkin('bauhaus')}>Bauhaus</button>
                  <button type="button" role="radio" aria-checked={skin === 'industrial'} className={skin === 'industrial' ? 'on' : ''} onClick={() => onSkin('industrial')}>Industrial</button>
                </div>
                <p className="fx-dialog-sub">Tema</p>
                <div className="fx-seg" role="radiogroup" aria-label="Tema">
                  <button type="button" role="radio" aria-checked={theme === 'light'} className={theme === 'light' ? 'on' : ''} onClick={() => theme !== 'light' && onToggleTheme()}>Claro</button>
                  <button type="button" role="radio" aria-checked={theme === 'dark'} className={theme === 'dark' ? 'on' : ''} onClick={() => theme !== 'dark' && onToggleTheme()}>Escuro</button>
                </div>
                <p className="fx-dialog-sub">Animações</p>
                <div className="fx-seg" role="radiogroup" aria-label="Animações">
                  <button type="button" role="radio" aria-checked={motion === 'auto'} className={motion === 'auto' ? 'on' : ''} onClick={() => changeMotion('auto')}>Normais</button>
                  <button type="button" role="radio" aria-checked={motion === 'reduced'} className={motion === 'reduced' ? 'on' : ''} onClick={() => changeMotion('reduced')}>Reduzidas</button>
                </div>
              </>
            ) : (
              <>
                <h4>Central de Campo — Rede &amp; OTDR</h4>
                <p className="fx-dialog-sub">Versão {version}</p>
                <p>Ferramentas essenciais para o técnico de campo: OTDR, carimbo de fibras, calculadora óptica, topologia e mais.</p>
                <p className="fx-dialog-sub">Build: {new Date(buildTime).toLocaleString('pt-BR')}</p>
              </>
            )}
            <button type="button" className="fx-dialog-close" onClick={() => setDialog(null)}>Fechar</button>
          </div>
        </div>
      )}
    </div>
  );
}
