import { useRef, useEffect, type CSSProperties, type HTMLAttributes, type ReactNode } from 'react';
import { X } from 'lucide-react';
import { cn } from '../lib';

type Tone = 'default' | 'accent' | 'success' | 'warn' | 'danger' | 'quiet';

interface CardProps extends HTMLAttributes<HTMLDivElement> {
  tone?: Tone;
}

export function Card({ tone = 'default', className, children, ...rest }: CardProps) {
  return (
    <div className={cn('card', 'card--' + tone, className)} {...rest}>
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
  live = false,
}: {
  value: number;
  label: string;
  sublabel?: ReactNode;
  size?: 'sm' | 'md' | 'lg';
  tone?: 'cyan' | 'violet' | 'amber' | 'emerald';
  suffix?: string;
  live?: boolean;
}) {
  const safe = Math.max(0, Math.min(100, Math.round(value)));
  return (
    <div
      className={cn('gauge', `gauge--${size}`, `gauge--${tone}`, live && 'gauge--live')}
      style={{ '--p': safe } as CSSProperties}
      title={`${label} · ${safe}%${typeof sublabel === 'string' ? ' · ' + sublabel : ''}`}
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
            <i />
            实时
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
  disabled,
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

export function Pill({
  children,
  tone = 'neutral',
  dot = false,
  className,
}: {
  children: ReactNode;
  tone?: 'neutral' | 'ok' | 'warn' | 'danger' | 'info' | 'violet';
  dot?: boolean;
  className?: string;
}) {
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
  busy = false,
  onClose,
  size = 'md',
  children,
  footer,
}: {
  open: boolean;
  title: string;
  subtitle?: string;
  busy?: boolean;
  onClose: () => void;
  size?: 'sm' | 'md' | 'lg';
  children: ReactNode;
  footer?: ReactNode;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const node = dialog.current;
    if (open && node) {
      node.showModal();
      return () => node.close();
    }
  }, [open]);
  if (!open) return null;
  return (
    <dialog
      className="modal-layer"
      ref={dialog}
      aria-label={title}
      onCancel={(e) => {
        e.preventDefault();
        if (!busy) onClose();
      }}
      onMouseDown={(e) => {
        if (!busy && e.target === e.currentTarget) onClose();
      }}
    >
      <div className={cn('modal card', `modal--${size}`)}>
        <div className="modal__head">
          <div>
            <h2>{title}</h2>
            {subtitle ? <p>{subtitle}</p> : null}
          </div>
          {!busy && (
            <button type="button" className="icon-btn" onClick={onClose} aria-label="关闭">
              <X size={17} />
            </button>
          )}
        </div>
        <div className="modal__body">{children}</div>
        {footer ? <div className="modal__foot">{footer}</div> : null}
      </div>
    </dialog>
  );
}

export function EmptyState({
  icon,
  title,
  description,
  action,
}: {
  icon: ReactNode;
  title: string;
  description?: string;
  action?: ReactNode;
}) {
  return (
    <div className="empty">
      <div className="empty__icon">{icon}</div>
      <h3>{title}</h3>
      {description ? <p>{description}</p> : null}
      {action ? <div className="empty__action">{action}</div> : null}
    </div>
  );
}

export function Heading({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <header className="heading">
      <h1>{title}</h1>
      <div className="actions">{children}</div>
    </header>
  );
}

export function IconButton({
  label,
  children,
  className,
  ...props
}: React.ButtonHTMLAttributes<HTMLButtonElement> & { label: string }) {
  return (
    <button type="button" title={label} aria-label={label} className={cn('icon-btn', className)} {...props}>
      {children}
    </button>
  );
}

export function Tabs<T extends string>({
  options,
  value,
  onChange,
  label,
}: {
  options: readonly T[];
  value: T;
  onChange: (v: T) => void;
  label: string;
}) {
  return (
    <div className="segmented" role="group" aria-label={label}>
      {options.map((option) => (
        <button
          key={option}
          className={cn(value === option && 'is-active')}
          aria-pressed={value === option}
          onClick={() => onChange(option)}
        >
          {option}
        </button>
      ))}
    </div>
  );
}
