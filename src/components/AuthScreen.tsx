/**
 * AuthScreen.tsx — tela de login/cadastro com usuário e senha.
 * Substitui o login Google/Firebase: contas ficam no backend próprio
 * (bcrypt, sessão HttpOnly, bloqueio por força bruta no servidor).
 */
import React, { useEffect, useState } from 'react';
import * as api from '../lib/api';

interface Props {
  onAuthed: (user: api.AuthUser) => void;
  /** Opcional: mostra um link para voltar ao Modo Local (sem servidor) */
  onBack?: () => void;
}

type Mode = 'login' | 'register';

export default function AuthScreen({ onAuthed, onBack }: Props) {
  const [mode, setMode] = useState<Mode>('login');
  const [username, setUsername] = useState('');
  const [name, setName] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [showPw, setShowPw] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [errorHint, setErrorHint] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // Foco no primeiro campo ao abrir / trocar de modo
  useEffect(() => {
    const el = document.getElementById('auth-username');
    el?.focus();
  }, [mode]);

  const switchMode = (m: Mode) => {
    if (m === mode) return;
    setMode(m);
    setError(null);
    setErrorHint(null);
    setPassword('');
    setConfirm('');
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setErrorHint(null);
    const uname = username.trim();

    if (!/^[a-zA-Z0-9][a-zA-Z0-9_.-]{2,31}$/.test(uname)) {
      setError('Nome de usuário inválido.');
      setErrorHint('Use 3–32 caracteres: letras, números, ponto, underline ou hífen (ex.: antonio.silva, 80654158).');
      return;
    }
    if (password.length < 8) {
      setError('A senha está curta.');
      setErrorHint('A senha precisa ter no mínimo 8 caracteres.');
      return;
    }
    if (mode === 'register' && password !== confirm) {
      setError('As senhas não conferem.');
      setErrorHint('A confirmação deve ser exatamente igual à senha. Confira se o Caps Lock não está ativo.');
      return;
    }

    setBusy(true);
    try {
      const user =
        mode === 'login'
          ? await api.login(uname, password)
          : await api.register(uname, password, name.trim() || null);
      onAuthed(user);
    } catch (err: any) {
      setBusy(false);
      const msg = err?.message || 'Erro de conexão com o servidor.';
      if (mode === 'register') {
        if (err?.status === 409 || /já está em uso/i.test(msg)) {
          setError('Este nome de usuário já está registrado.');
          setErrorHint('Se a conta é sua, volte para "Já tenho conta" e digite a senha dela. Esqueceu a senha? O administrador pode redefini-la.');
        } else if (/conex/i.test(msg) || err?.status === 500) {
          setError('Não consegui falar com o servidor.');
          setErrorHint('Verifique se o aplicativo do servidor (backend) está em execução e tente novamente.');
          return; // mantém os campos para não perder a digitação
        } else {
          setError(msg);
          setErrorHint('Ajuste os dados e tente de novo.');
        }
        return; // no cadastro, mantém os campos
      }
      // login
      if (err?.status === 401) {
        setError('Usuário ou senha incorretos.');
        setErrorHint('Confira os dados — se você ainda não criou uma conta, use a aba "Criar conta" acima. Esqueceu a senha? O administrador pode redefini-la.');
      } else if (err?.status === 429) {
        setError(msg);
        setErrorHint('Houve muitas tentativas seguidas. Espere alguns minutos para tentar de novo.');
      } else if (/conex/i.test(msg) || err?.status === 500) {
        setError('Não consegui falar com o servidor.');
        setErrorHint('Verifique se o aplicativo do servidor (backend) está em execução e tente novamente.');
      } else {
        setError(msg);
      }
      return; // mantém os campos digitados
    }
  };

  return (
    <div className="auth-screen">
      <div className="auth-card">
        {/* Cabeçalho */}
        <div className="auth-header">
          <div className="auth-logo-well">
            <i className="fas fa-network-wired"></i>
          </div>
          <h1>Central de Campo</h1>
          <p>Rede &amp; OTDR · v4.0</p>
        </div>

        {/* Seletor: já tenho conta / criar conta */}
        <div className="auth-tabs" role="tablist">
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'login'}
            className={`auth-tab ${mode === 'login' ? 'active' : ''}`}
            onClick={() => switchMode('login')}
          >
            Já tenho conta
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'register'}
            className={`auth-tab is-register ${mode === 'register' ? 'active' : ''}`}
            onClick={() => switchMode('register')}
          >
            Criar conta
          </button>
        </div>

        <form onSubmit={submit} className="auth-form" noValidate>
          {/* Usuário */}
          <div>
            <label htmlFor="auth-username" className="auth-label">
              Usuário
            </label>
            <input
              id="auth-username"
              type="text"
              className="auth-input"
              placeholder="ex.: antonio.silva ou 80654158"
              autoComplete="username"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              disabled={busy}
            />
            {mode === 'register' && (
              <div className="auth-hint">
                3–32 caracteres · letras, números, . _ -
              </div>
            )}
          </div>

          {/* Nome (apenas cadastro) */}
          {mode === 'register' && (
            <div>
              <label htmlFor="auth-name" className="auth-label">
                Seu nome <span style={{ fontWeight: 600, opacity: 0.7 }}>(opcional)</span>
              </label>
              <input
                id="auth-name"
                type="text"
                className="auth-input"
                placeholder="ex.: Antonio Silva"
                autoComplete="name"
                value={name}
                onChange={(e) => setName(e.target.value)}
                disabled={busy}
              />
            </div>
          )}

          {/* Senha */}
          <div>
            <label htmlFor="auth-password" className="auth-label">
              {mode === 'register' ? 'Senha (mínimo 8 caracteres)' : 'Senha'}
            </label>
            <div className="auth-pw-wrap">
              <input
                id="auth-password"
                type={showPw ? 'text' : 'password'}
                className="auth-input auth-input--pw"
                placeholder="digite sua senha"
                autoComplete={mode === 'register' ? 'new-password' : 'current-password'}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                disabled={busy}
              />
              <button
                type="button"
                className="auth-pw-toggle"
                aria-label={showPw ? 'Ocultar senha' : 'Mostrar senha'}
                onClick={() => setShowPw((v) => !v)}
                tabIndex={-1}
              >
                <i className={`fas ${showPw ? 'fa-eye-slash' : 'fa-eye'}`}></i>
              </button>
            </div>
          </div>

          {/* Confirmar senha (apenas cadastro) */}
          {mode === 'register' && (
            <div>
              <label htmlFor="auth-confirm" className="auth-label">
                Repita a senha
              </label>
              <input
                id="auth-confirm"
                type={showPw ? 'text' : 'password'}
                className="auth-input"
                placeholder="digite a mesma senha de novo"
                autoComplete="new-password"
                value={confirm}
                onChange={(e) => setConfirm(e.target.value)}
                disabled={busy}
              />
              <div className="auth-hint">
                Digite a mesma senha novamente para evitar erro de digitação.
              </div>
            </div>
          )}

          {/* Erro */}
          {error && (
            <div className="auth-error" role="alert">
              <div className="auth-error-title">
                <i className="fas fa-exclamation-circle" style={{ marginRight: '6px' }}></i>
                {error}
              </div>
              {errorHint && (
                <div className="auth-error-hint">{errorHint}</div>
              )}
            </div>
          )}

          {/* Ação principal — rótulo único por modo */}
          <button
            type="submit"
            disabled={busy}
            className={`auth-submit ${mode === 'register' ? 'is-register' : ''}`}
            style={{ opacity: busy ? 0.7 : 1, cursor: busy ? 'wait' : 'pointer' }}
          >
            {busy ? (
              <>
                <i className="fas fa-spinner fa-spin" style={{ marginRight: '8px' }}></i>
                Verificando...
              </>
            ) : mode === 'login' ? (
              'Entrar com minha conta'
            ) : (
              'Criar minha conta e entrar'
            )}
          </button>
        </form>

        {/* Rodapé */}
        <p className="auth-foot">
          Esqueceu a senha? O <strong>administrador</strong> pode redefini-la pelo painel.
          <br />
          Sua senha é guardada como hash no servidor — nunca em texto.
        </p>
        {onBack && (
          <p className="auth-back-wrap">
            <button type="button" onClick={onBack} className="auth-back-btn">
              <i className="fas fa-arrow-left" aria-hidden="true"></i> Continuar sem conta (Modo Local)
            </button>
          </p>
        )}
      </div>
    </div>
  );
}
