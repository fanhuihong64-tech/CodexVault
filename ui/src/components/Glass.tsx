import { useRef, type CSSProperties, type HTMLAttributes, type PointerEvent, type ReactNode } from 'react';
import { X } from 'lucide-react';
import { cn, useAnimatedNumber } from '../lib';

type Tone = 'default' | 'accent' | 'success' | 'warn' | 'danger' | 'quiet';

export type IconTone = 'cyan' | 'violet' | 'emerald' | 'amber' | 'danger' | 'neutral';

/** One icon-tile language for navigation and every module header. */
export function IconTile({ icon, tone = 'cyan', size = 'md' }: { icon: ReactNode; tone?: IconTone; size?: 'sm' | 'md' }) {
  return (
    <span className={cn('icon-tile', `icon-tile--${tone}`, size === 'sm' && 'icon-tile--sm')} aria-hidden="true">
      {icon}
    </span>
  );
}

/** The single module shell: icon tile + title/description + actions, then body. */
export function Module({
  icon,
  tone = 'cyan',
  title,
  description,
  actions,
  footer,
  className,
  children
}: {
  icon?: ReactNode;
  tone?: IconTone;
  title: string;
  description?: string;
  actions?: ReactNode;
  footer?: ReactNode;
  className?: string;
  children: ReactNode;
}) {
  return (
    <section className={cn('glass-card module', className)}>
      <header className="module__head">
        {icon ? <IconTile icon={icon} tone={tone} /> : null}
        <div className="module__title">
          <h3>{title}</h3>
          {description ? <p>{description}</p> : null}
        </div>
        {actions ? <div className="module__actions">{actions}</div> : null}
      </header>
      <div className="module__body">{children}</div>
      {footer ? <footer className="module__foot">{footer}</footer> : null}
    </section>
  );
}

interface GlowCardProps extends HTMLAttributes<HTMLDivElement> {
  tone?: Tone;
  interactive?: boolean;
  padded?: boolean;
}

export function GlowCard({ tone = 'default', interactive = false, padded = true, className, children, onPointerMove, onPointerLeave, style, ...rest }: GlowCardProps) {
  const ref = useRef<HTMLDivElement>(null);

  const move = (event: PointerEvent<HTMLDivElement>) => {
    const el = ref.current;
    if (el) {
      const rect = el.getBoundingClientRect();
      const x = event.clientX - rect.left;
      const y = event.clientY - rect.top;
      el.style.setProperty('--sx', `${(x / rect.width) * 100}%`);
      el.style.setProperty('--sy', `${(y / rect.height) * 100}%`);
      if (interactive) {
        const rx = ((0.5 - y / rect.height) * 4).toFixed(2);
        const ry = ((x / rect.width - 0.5) * 5).toFixed(2);
        el.style.setProperty('--rx', `${rx}deg`);
        el.style.setProperty('--ry', `${ry}deg`);
      }
    }
    onPointerMove?.(event);
  };

  const leave = (event: PointerEvent<HTMLDivElement>) => {
    const el = ref.current;
    if (el) {
      el.style.setProperty('--rx', '0deg');
      el.style.setProperty('--ry', '0deg');
    }
    onPointerLeave?.(event);
  };

  return (
    <div
      ref={ref}
      className={cn('glass-card', `glass-card--${tone}`, padded && 'glass-card--padded', interactive && 'glass-card--interactive', className)}
      style={{ ...(style as CSSProperties) }}
      onPointerMove={move}
      onPointerLeave={leave}
      {...rest}
    >
      {children}
    </div>
  );
}

export function Gauge({
  value,
  label,
  sublabel,
  size = 'md',
  tone = 'cyan',
  suffix = '%',
  live = false
}: {
  value: number;
  label: string;
  sublabel?: string;
  size?: 'sm' | 'md' | 'lg';
  tone?: 'cyan' | 'violet' | 'amber' | 'emerald';
  suffix?: string;
  live?: boolean;
}) {
  const animated = useAnimatedNumber(value);
  const safe = Math.max(0, Math.min(100, Math.round(animated)));
  return (
    <div
      className={cn('gauge', `gauge--${size}`, `gauge--${tone}`, live && 'gauge--live')}
      style={{ '--p': safe } as CSSProperties}
      title={`${label} · ${safe}%${sublabel ? ' · ' + sublabel : ''}`}
    >
      <div className="gauge__head">
        <span className="gauge__label">{label}</span>
        <strong className="gauge__value">
          {safe}
          <small>{suffix}</small>
        </strong>
      </div>
      <div className="gauge__track" aria-hidden="true">
        <i />
      </div>
      <div className="gauge__foot">
        {sublabel ? <span className="gauge__sub">{sublabel}</span> : <span />}
        {live ? (
          <span className="gauge__live">
            <i />实时
          </span>
        ) : null}
      </div>
    </div>
  );
}

export function Toggle({
  checked,
  onChange,
  label,
  hint,
  disabled
}: {
  checked: boolean;
  onChange: (value: boolean) => void;
  label: string;
  hint?: string;
  disabled?: boolean;
}) {
  return (
    <div className={cn('toggle-row', disabled && 'is-disabled')}>
      <div className="toggle-row__text">
        <span className="toggle-row__label">{label}</span>
        {hint ? <span className="toggle-row__hint">{hint}</span> : null}
      </div>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        aria-label={label}
        className={cn('toggle', checked && 'is-on')}
        onClick={() => !disabled && onChange(!checked)}
        disabled={disabled}
      >
        <span className="toggle__thumb" />
      </button>
    </div>
  );
}

export function Pill({ children, tone = 'neutral', dot = false, className }: { children: ReactNode; tone?: 'neutral' | 'ok' | 'warn' | 'danger' | 'info' | 'violet'; dot?: boolean; className?: string }) {
  return (
    <span className={cn('pill', `pill--${tone}`, className)}>
      {dot ? <span className="pill__dot" /> : null}
      {children}
    </span>
  );
}

export function Modal({
  open,
  title,
  subtitle,
  onClose,
  size = 'md',
  children,
  footer
}: {
  open: boolean;
  title: string;
  subtitle?: string;
  onClose: () => void;
  size?: 'sm' | 'md' | 'lg';
  children: ReactNode;
  footer?: ReactNode;
}) {
  if (!open) return null;
  return (
    <div className="modal-layer" role="presentation" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className={cn('modal glass-card', `modal--${size}`)} role="dialog" aria-modal="true" aria-label={title}>
        <div className="modal__head">
          <div>
            <h2>{title}</h2>
            {subtitle ? <p>{subtitle}</p> : null}
          </div>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="关闭">
            <X size={17} />
          </button>
        </div>
        <div className="modal__body">{children}</div>
        {footer ? <div className="modal__foot">{footer}</div> : null}
      </div>
    </div>
  );
}

export function Logo({ compact = false }: { compact?: boolean }) {
  return (
    <div className={cn('brand', compact && 'brand--compact')}>
      <span className="brand__mark" aria-hidden="true">
        <svg viewBox="0 0 40 40" fill="none">
          <rect x="6" y="5" width="28" height="30" rx="6" stroke="currentColor" strokeWidth="2" />
          <path d="M13 17h14M13 22h10M13 27h7" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
          <circle cx="28" cy="12" r="2" fill="currentColor" />
        </svg>
      </span>
      {!compact ? (
        <span className="brand__text">
          <strong>CodexVault</strong>
          <small>FUSION · RUST CORE</small>
        </span>
      ) : null}
    </div>
  );
}

export function EmptyState({ icon, title, description, action }: { icon: ReactNode; title: string; description?: string; action?: ReactNode }) {
  return (
    <div className="empty">
      <div className="empty__icon">{icon}</div>
      <h3>{title}</h3>
      {description ? <p>{description}</p> : null}
      {action ? <div className="empty__action">{action}</div> : null}
    </div>
  );
}

export function SectionHead({ eyebrow, title, description, actions }: { eyebrow?: string; title: string; description?: string; actions?: ReactNode }) {
  return (
    <div className="section-head">
      <div className="section-head__text">
        {eyebrow ? <span className="eyebrow">{eyebrow}</span> : null}
        <h1>{title}</h1>
        {description ? <p>{description}</p> : null}
      </div>
      {actions ? <div className="section-head__actions">{actions}</div> : null}
    </div>
  );
}

export function SkeletonBlock({ lines = 3 }: { lines?: number }) {
  return (
    <div className="skeleton">
      {Array.from({ length: lines }, (_, i) => (
        <span key={i} style={{ width: `${70 + ((i * 13) % 24)}%` }} />
      ))}
    </div>
  );
}