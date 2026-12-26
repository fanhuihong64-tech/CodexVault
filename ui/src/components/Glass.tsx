import { useRef, type CSSProperties, type HTMLAttributes, type PointerEvent, type ReactNode } from 'react';
import { X } from 'lucide-react';
import { cn } from '../lib';

type Tone = 'default' | 'accent' | 'success' | 'warn' | 'danger' | 'quiet';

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
  suffix = '%'
}: {
  value: number;
  label: string;
  sublabel?: string;
  size?: 'sm' | 'md' | 'lg';
  tone?: 'cyan' | 'violet' | 'amber' | 'emerald';
  suffix?: string;
}) {
  const safe = Math.max(0, Math.min(100, Math.round(value)));
  return (
    <div className={cn('gauge', `gauge--${size}`, `gauge--${tone}`)} style={{ '--p': safe } as CSSProperties}>
      <div className="gauge__ring">
        <div className="gauge__core">
          <strong className="gauge__value">
            {safe}
            <small>{suffix}</small>
          </strong>
          <span className="gauge__label">{label}</span>
        </div>
      </div>
      {sublabel ? <span className="gauge__sub">{sublabel}</span> : null}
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
          <defs>
            <linearGradient id="cvA" x1="5" y1="5" x2="35" y2="35" gradientUnits="userSpaceOnUse">
              <stop stopColor="#9CF5FF" />
              <stop offset="0.52" stopColor="#7C9CFF" />
              <stop offset="1" stopColor="#C779FF" />
            </linearGradient>
            <linearGradient id="cvB" x1="13" y1="10" x2="30" y2="32" gradientUnits="userSpaceOnUse">
              <stop stopColor="white" stopOpacity="0.92" />
              <stop offset="1" stopColor="#DCE8FF" stopOpacity="0.5" />
            </linearGradient>
          </defs>
          <rect x="3" y="3" width="34" height="34" rx="12" fill="url(#cvA)" fillOpacity="0.22" stroke="url(#cvA)" strokeWidth="1.2" />
          <rect x="11" y="8" width="20" height="23" rx="6" fill="url(#cvB)" fillOpacity="0.28" transform="rotate(7 21 19.5)" />
          <rect x="8" y="10" width="20" height="22" rx="6" fill="url(#cvB)" />
          <circle cx="18" cy="20" r="3.1" fill="#17203B" />
          <rect x="16.7" y="21" width="2.6" height="6" rx="1.3" fill="#17203B" />
          <circle cx="27.5" cy="12.5" r="2" fill="#B9F6FF" />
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
      <div>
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