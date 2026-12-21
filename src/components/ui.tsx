import { Link } from "@tanstack/react-router";
import {
  Calendar,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Copy,
  Loader2,
  Minus,
  Plus,
  Search,
  ShieldOff,
  X,
} from "lucide-react";
import {
  type ButtonHTMLAttributes,
  Children,
  createContext,
  Fragment,
  type InputHTMLAttributes,
  isValidElement,
  type KeyboardEvent,
  type ReactNode,
  type TextareaHTMLAttributes,
  useCallback,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";

export const cx = (...c: (string | false | null | undefined)[]) => c.filter(Boolean).join(" ");

// --- layout -------------------------------------------------------------------

export type Crumb = { to: string; label: string; params?: Record<string, string> };

export function Page({
  title,
  description,
  actions,
  crumbs,
  children,
}: {
  title: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
  crumbs?: Crumb[];
  children: ReactNode;
}) {
  return (
    <div className="mx-auto max-w-6xl px-4 py-6 sm:px-8 sm:py-8">
      {crumbs && (
        <nav className="mb-2 flex items-center gap-1 text-sm text-slate-500">
          {crumbs.map((c) => (
            <span key={c.to} className="flex items-center gap-1">
              <Link to={c.to} params={c.params} className="hover:text-slate-900">
                {c.label}
              </Link>
              <ChevronRight className="h-3.5 w-3.5" />
            </span>
          ))}
        </nav>
      )}
      <header className="mb-6 flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0">
          <h1 className="text-2xl font-semibold tracking-tight text-slate-900">{title}</h1>
          {description && <p className="mt-1 max-w-2xl text-sm text-slate-500">{description}</p>}
        </div>
        {actions && <div className="flex shrink-0 items-center gap-2">{actions}</div>}
      </header>
      <div className="space-y-6">{children}</div>
    </div>
  );
}

export function Card({
  title,
  description,
  actions,
  children,
  className,
  flush,
}: {
  title?: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
  className?: string;
  /** No inner padding (for tables). */
  flush?: boolean;
}) {
  return (
    <section className={cx("rounded-xl border border-slate-200 bg-white shadow-xs", className)}>
      {(title || actions) && (
        <header className="flex items-start justify-between gap-3 border-b border-slate-100 px-5 py-3.5">
          <div>
            <h2 className="text-sm font-semibold text-slate-900">{title}</h2>
            {description && <p className="mt-0.5 text-xs text-slate-500">{description}</p>}
          </div>
          {actions && <div className="flex items-center gap-2">{actions}</div>}
        </header>
      )}
      <div className={flush ? "" : "p-5"}>{children}</div>
    </section>
  );
}

// --- controls -----------------------------------------------------------------

type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: "primary" | "secondary" | "danger" | "ghost";
  size?: "sm" | "md";
  loading?: boolean;
  icon?: ReactNode;
};

export function Button({
  variant = "primary",
  size = "md",
  loading,
  icon,
  className,
  children,
  disabled,
  ...props
}: ButtonProps) {
  return (
    <button
      type="button"
      {...props}
      disabled={disabled || loading}
      className={cx(
        "inline-flex items-center justify-center gap-1.5 rounded-lg font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-slate-900 disabled:cursor-not-allowed disabled:opacity-50",
        size === "md" ? "px-3.5 py-2 text-sm" : "px-2.5 py-1 text-xs",
        variant === "primary" && "bg-slate-900 text-white hover:bg-slate-700",
        variant === "secondary" && "border border-slate-300 bg-white text-slate-800 hover:bg-slate-50",
        variant === "danger" && "bg-red-600 text-white hover:bg-red-700",
        variant === "ghost" && "text-slate-600 hover:bg-slate-100 hover:text-slate-900",
        className,
      )}
    >
      {loading ? <Loader2 className="h-4 w-4 animate-spin" /> : icon}
      {children}
    </button>
  );
}

const field =
  "w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 placeholder:text-slate-400 focus:border-slate-900 focus:outline-none focus:ring-1 focus:ring-slate-900 disabled:bg-slate-50 disabled:text-slate-500";
export const Input = (p: InputHTMLAttributes<HTMLInputElement>) => <input {...p} className={cx(field, p.className)} />;
export const Textarea = (p: TextareaHTMLAttributes<HTMLTextAreaElement>) => (
  <textarea rows={3} {...p} className={cx(field, p.className)} />
);

const focusRing =
  "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-900 focus-visible:ring-offset-1";

/** A checkbox drawn by the portal instead of the browser. It is still a real checkbox input. */
export function Checkbox({ className, ...p }: Omit<InputHTMLAttributes<HTMLInputElement>, "type">) {
  return (
    <span className={cx("relative inline-flex h-4 w-4 shrink-0", className)}>
      <input
        type="checkbox"
        {...p}
        className={cx(
          "peer h-4 w-4 cursor-pointer appearance-none rounded border border-slate-300 bg-white transition-colors checked:border-slate-900 checked:bg-slate-900 disabled:cursor-default disabled:opacity-50",
          focusRing,
        )}
      />
      <Check
        strokeWidth={3.5}
        className="pointer-events-none absolute inset-0 m-auto hidden h-3 w-3 text-white peer-checked:block"
      />
    </span>
  );
}

/** An on/off switch, for a setting that is either on or off. */
export function Toggle({
  checked,
  onChange,
  disabled,
  className,
  ...aria
}: {
  checked: boolean;
  onChange: (v: boolean) => void;
  disabled?: boolean;
  className?: string;
  id?: string;
  "aria-label"?: string;
}) {
  return (
    <span className={cx("relative inline-flex h-5 w-9 shrink-0", className)}>
      <input
        type="checkbox"
        role="switch"
        aria-checked={checked}
        {...aria}
        checked={checked}
        disabled={disabled}
        onChange={(e) => onChange(e.target.checked)}
        className={cx(
          "peer h-5 w-9 cursor-pointer appearance-none rounded-full bg-slate-300 transition-colors checked:bg-slate-900 disabled:cursor-default disabled:opacity-50",
          focusRing,
        )}
      />
      <span className="pointer-events-none absolute top-0.5 left-0.5 h-4 w-4 rounded-full bg-white shadow-sm transition-transform peer-checked:translate-x-4" />
    </span>
  );
}

/** A whole number with buttons to step it. Always reports a whole number within min and max. */
export function NumberInput({
  value,
  onChange,
  min = 0,
  max = Number.MAX_SAFE_INTEGER,
  step = 1,
  disabled,
  className,
  ...aria
}: {
  value: number;
  onChange: (v: number) => void;
  min?: number;
  max?: number;
  step?: number;
  disabled?: boolean;
  className?: string;
  id?: string;
  "aria-label"?: string;
}) {
  const [draft, setDraft] = useState(String(value));
  useEffect(() => setDraft(String(value)), [value]);
  const clamp = (n: number) => Math.min(max, Math.max(min, Math.round(n)));
  const set = (n: number) => {
    const next = clamp(n);
    setDraft(String(next));
    if (next !== value) onChange(next);
  };
  const stepper =
    "flex h-full w-8 items-center justify-center text-slate-500 hover:bg-slate-50 hover:text-slate-900 disabled:pointer-events-none disabled:opacity-40";
  return (
    <span
      className={cx(
        "flex h-[38px] w-36 items-stretch overflow-hidden rounded-lg border border-slate-300 bg-white focus-within:border-slate-900 focus-within:ring-1 focus-within:ring-slate-900",
        disabled && "bg-slate-50 text-slate-500",
        className,
      )}
    >
      <input
        {...aria}
        type="text"
        inputMode="numeric"
        role="spinbutton"
        aria-valuenow={value}
        aria-valuemin={min}
        aria-valuemax={max === Number.MAX_SAFE_INTEGER ? undefined : max}
        disabled={disabled}
        value={draft}
        onChange={(e) => {
          const text = e.target.value.replace(/[^0-9-]/g, "");
          setDraft(text);
          // Typing passes on what is already a valid value; anything else waits for blur.
          const n = Number(text);
          if (text && Number.isFinite(n) && clamp(n) === n && n !== value) onChange(n);
        }}
        onBlur={() => (draft && Number.isFinite(Number(draft)) ? set(Number(draft)) : setDraft(String(value)))}
        onKeyDown={(e) => {
          if (e.key !== "ArrowUp" && e.key !== "ArrowDown") return;
          e.preventDefault();
          set(value + (e.key === "ArrowUp" ? step : -step));
        }}
        className="w-full min-w-0 bg-transparent px-3 text-sm text-slate-900 tabular-nums focus:outline-none"
      />
      <button
        type="button"
        tabIndex={-1}
        className={cx(stepper, "border-slate-200 border-l")}
        disabled={disabled || value <= min}
        onClick={() => set(value - step)}
      >
        <Minus className="h-3.5 w-3.5" />
        <span className="sr-only">Less</span>
      </button>
      <button
        type="button"
        tabIndex={-1}
        className={cx(stepper, "border-slate-200 border-l")}
        disabled={disabled || value >= max}
        onClick={() => set(value + step)}
      >
        <Plus className="h-3.5 w-3.5" />
        <span className="sr-only">More</span>
      </button>
    </span>
  );
}

// --- popovers -------------------------------------------------------------------

/**
 * A panel that opens under a button, in the browser's top layer (the Popover API), so it is never cut off by
 * a dialog or a scrolling card. The browser closes it on Escape and on a click elsewhere.
 */
function usePopover(matchWidth = false) {
  const id = useId();
  const anchor = useRef<HTMLButtonElement>(null);
  const pop = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);

  const place = useCallback(() => {
    const a = anchor.current;
    const p = pop.current;
    if (!a || !p) return;
    const r = a.getBoundingClientRect();
    if (matchWidth) p.style.minWidth = `${r.width}px`;
    const below = window.innerHeight - r.bottom;
    const above = below < p.offsetHeight + 12 && r.top > below;
    p.style.top = `${above ? Math.max(8, r.top - p.offsetHeight - 4) : r.bottom + 4}px`;
    p.style.left = `${Math.max(8, Math.min(r.left, window.innerWidth - p.offsetWidth - 8))}px`;
    p.style.visibility = "visible";
  }, [matchWidth]);

  useEffect(() => {
    const p = pop.current;
    if (!p) return;
    const onToggle = (e: Event) => {
      const isOpen = (e as ToggleEvent).newState === "open";
      if (!isOpen) p.style.visibility = "hidden";
      setOpen(isOpen);
    };
    p.addEventListener("toggle", onToggle);
    return () => p.removeEventListener("toggle", onToggle);
  }, []);

  // Placed after every render while open: its height changes with its content.
  useLayoutEffect(() => {
    if (!open) return;
    place();
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    return () => {
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
    };
  });

  const isShown = () => pop.current?.matches(":popover-open") ?? false;
  const show = () => !isShown() && pop.current?.showPopover();
  /** Close, and put focus back on the button. */
  const close = () => {
    if (isShown()) pop.current?.hidePopover();
    anchor.current?.focus();
  };
  return { id, anchor, pop, open, show, close };
}

const popoverPanel =
  "fixed inset-auto m-0 rounded-xl border border-slate-200 bg-white text-slate-900 shadow-lg shadow-slate-900/10";

// --- select ---------------------------------------------------------------------

type SelectOption = { value: string; label: ReactNode; text: string; disabled: boolean };

const textOf = (n: ReactNode): string =>
  typeof n === "string" || typeof n === "number" ? String(n) : Array.isArray(n) ? n.map(textOf).join("") : "";

/** The <option> children of a Select, through fragments and conditions. */
function optionsOf(children: ReactNode): SelectOption[] {
  const out: SelectOption[] = [];
  Children.forEach(children, (c) => {
    if (!isValidElement<{ value?: string; disabled?: boolean; children?: ReactNode }>(c)) return;
    if (c.type === Fragment) out.push(...optionsOf(c.props.children));
    else if (c.type === "option")
      out.push({
        value: String(c.props.value ?? textOf(c.props.children)),
        label: c.props.children,
        text: textOf(c.props.children),
        disabled: !!c.props.disabled,
      });
  });
  return out;
}

/**
 * A select drawn by the portal. Written like the native one, with <option> children and
 * `onChange={(e) => e.target.value}`; an option with an empty value is the placeholder.
 */
export function Select({
  value,
  onChange,
  children,
  disabled,
  required,
  className,
  ...aria
}: {
  value: string;
  onChange: (e: { target: { value: string } }) => void;
  children: ReactNode;
  disabled?: boolean;
  required?: boolean;
  className?: string;
  id?: string;
  "aria-label"?: string;
}) {
  const options = optionsOf(children);
  const { id, anchor, pop, open, show, close } = usePopover(true);
  const selected = options.findIndex((o) => o.value === value);
  const shown = options[selected] ?? options[0];
  const [active, setActive] = useState(0);

  // biome-ignore lint/correctness/useExhaustiveDependencies: only when it opens
  useEffect(() => {
    if (open) setActive(Math.max(0, selected));
  }, [open]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: follows the highlighted option
  useEffect(() => {
    if (open) pop.current?.querySelector('[data-active="true"]')?.scrollIntoView({ block: "nearest" });
  }, [open, active]);

  const pick = (i: number) => {
    const o = options[i];
    if (!o || o.disabled) return;
    if (o.value !== value) onChange({ target: { value: o.value } });
    close();
  };
  const next = (from: number, step: number) => {
    for (let n = 1; n <= options.length; n++) {
      const i = (from + step * n + options.length * n) % options.length;
      if (!options[i].disabled) return i;
    }
    return from;
  };
  const onKeyDown = (e: KeyboardEvent<HTMLButtonElement>) => {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      if (!open) show();
      else setActive(next(active, e.key === "ArrowDown" ? 1 : -1));
    } else if (open && (e.key === "Home" || e.key === "End")) {
      e.preventDefault();
      setActive(e.key === "Home" ? next(-1, 1) : next(options.length, -1));
    } else if (open && (e.key === "Enter" || e.key === " ")) {
      e.preventDefault();
      pick(active);
    } else if (open && e.key === "Tab") {
      close();
    } else if (e.key.length === 1 && e.key !== " " && !e.metaKey && !e.ctrlKey && !e.altKey) {
      // Type a letter to jump to the next option starting with it, as in a native select.
      const from = open ? active : selected;
      const order = options.map((_, i) => (from + 1 + i) % options.length);
      const hit = order.find(
        (i) => !options[i].disabled && options[i].text.toLowerCase().startsWith(e.key.toLowerCase()),
      );
      if (hit === undefined) return;
      if (open) setActive(hit);
      else if (options[hit].value !== value) onChange({ target: { value: options[hit].value } });
    }
  };

  return (
    <span className={cx("relative block", className)}>
      <button
        {...aria}
        ref={anchor}
        type="button"
        role="combobox"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={id}
        aria-activedescendant={open ? `${id}-${active}` : undefined}
        popoverTarget={id}
        disabled={disabled}
        onKeyDown={onKeyDown}
        className={cx(field, "flex items-center justify-between gap-2 text-left", !shown?.value && "text-slate-500")}
      >
        <span className="truncate">{shown?.label ?? "\u00a0"}</span>
        <ChevronDown className={cx("h-4 w-4 shrink-0 text-slate-400 transition-transform", open && "rotate-180")} />
      </button>
      {required && (
        // Lets the browser's own "fill in this field" check see an empty choice.
        <input
          tabIndex={-1}
          aria-hidden
          required
          value={value}
          onChange={() => {}}
          onFocus={() => anchor.current?.focus()}
          className="pointer-events-none absolute bottom-0 left-6 h-px w-px opacity-0"
        />
      )}
      {/* biome-ignore lint/a11y/useKeyWithClickEvents: keys are handled on the button, which keeps focus */}
      <div
        ref={pop}
        id={id}
        popover="auto"
        role="listbox"
        tabIndex={-1}
        style={{ visibility: "hidden" }}
        // Inside a <label>, a click here would otherwise count as a click on the button.
        onClick={(e) => e.preventDefault()}
        className={cx(popoverPanel, "max-h-72 max-w-[min(32rem,calc(100vw-1rem))] overflow-y-auto p-1")}
      >
        {open &&
          options.map((o, i) => (
            // biome-ignore lint/a11y/useKeyWithClickEvents: keys are handled on the button, which keeps focus
            <div
              key={o.value}
              id={`${id}-${i}`}
              role="option"
              tabIndex={-1}
              aria-selected={i === selected}
              aria-disabled={o.disabled || undefined}
              data-active={i === active}
              onMouseEnter={() => !o.disabled && setActive(i)}
              onClick={() => pick(i)}
              className={cx(
                "flex cursor-pointer items-center justify-between gap-3 rounded-lg px-2.5 py-2 text-sm",
                i === active && "bg-slate-100",
                o.disabled && "cursor-default text-slate-400",
                !o.value && "text-slate-500",
              )}
            >
              <span>{o.label}</span>
              {i === selected && <Check className="h-4 w-4 shrink-0 text-slate-900" />}
            </div>
          ))}
      </div>
    </span>
  );
}

export function SearchInput({
  value,
  onChange,
  placeholder = "Search",
  className,
}: {
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
  className?: string;
}) {
  return (
    <div className={cx("relative", className)}>
      <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
      <input
        type="search"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        className={cx(field, "pl-9")}
      />
    </div>
  );
}

export function Field({ label, hint, children }: { label: string; hint?: ReactNode; children: ReactNode }) {
  return (
    <label className="block space-y-1.5">
      <span className="text-sm font-medium text-slate-700">{label}</span>
      {children}
      {hint && <span className="block text-xs text-slate-500">{hint}</span>}
    </label>
  );
}

export function Badge({
  children,
  tone = "slate",
}: {
  children: ReactNode;
  tone?: "slate" | "green" | "amber" | "red" | "blue";
}) {
  const tones = {
    slate: "bg-slate-100 text-slate-700 ring-slate-200",
    green: "bg-emerald-50 text-emerald-700 ring-emerald-200",
    amber: "bg-amber-50 text-amber-800 ring-amber-200",
    red: "bg-red-50 text-red-700 ring-red-200",
    blue: "bg-blue-50 text-blue-700 ring-blue-200",
  };
  return (
    <span className={cx("inline-flex items-center rounded-md px-1.5 py-0.5 text-xs font-medium ring-1", tones[tone])}>
      {children}
    </span>
  );
}

export function Avatar({ src, label, size = "md" }: { src?: string | null; label: string; size?: "sm" | "md" }) {
  const dim = size === "md" ? "h-8 w-8 text-sm" : "h-6 w-6 text-xs";
  return src ? (
    <img src={src} alt="" className={cx(dim, "shrink-0 rounded-full")} referrerPolicy="no-referrer" />
  ) : (
    <span
      className={cx(
        dim,
        "flex shrink-0 items-center justify-center rounded-full bg-slate-200 font-medium text-slate-600",
      )}
    >
      {label.slice(0, 1).toUpperCase()}
    </span>
  );
}

// --- data display -------------------------------------------------------------

export function Table({
  head,
  children,
  loading,
  empty,
}: {
  head: ReactNode[];
  children: ReactNode;
  loading?: boolean;
  empty?: ReactNode;
}) {
  const rows = Array.isArray(children) ? children.flat().filter(Boolean) : children ? [children] : [];
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-left text-sm">
        <thead className="border-b border-slate-100 bg-slate-50/60 text-xs font-medium text-slate-500">
          <tr>
            {head.map((h, i) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: static header row
              <th key={i} className="px-5 py-2.5 font-medium">
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-100">
          {loading && !rows.length
            ? [0, 1, 2].map((r) => (
                <tr key={r}>
                  {head.map((_, i) => (
                    // biome-ignore lint/suspicious/noArrayIndexKey: placeholder cells
                    <td key={i} className="px-5 py-3.5">
                      <Skeleton className="h-4 w-3/4" />
                    </td>
                  ))}
                </tr>
              ))
            : rows.length
              ? children
              : empty && (
                  <tr>
                    <td colSpan={head.length}>{empty}</td>
                  </tr>
                )}
        </tbody>
      </table>
    </div>
  );
}

export const Td = ({ children, className }: { children?: ReactNode; className?: string }) => (
  <td className={cx("px-5 py-3 align-middle", className)}>{children}</td>
);

export const Skeleton = ({ className }: { className?: string }) => (
  <div className={cx("animate-pulse rounded bg-slate-200/70", className)} />
);

export function EmptyState({
  icon,
  title,
  description,
  action,
}: {
  icon: ReactNode;
  title: string;
  description?: ReactNode;
  action?: ReactNode;
}) {
  return (
    <div className="flex flex-col items-center px-6 py-12 text-center">
      <div className="mb-3 flex h-10 w-10 items-center justify-center rounded-full bg-slate-100 text-slate-500 [&>svg]:h-5 [&>svg]:w-5">
        {icon}
      </div>
      <p className="text-sm font-medium text-slate-900">{title}</p>
      {description && <p className="mt-1 max-w-sm text-sm text-slate-500">{description}</p>}
      {action && <div className="mt-4">{action}</div>}
    </div>
  );
}

export function ErrorNote({ error }: { error: unknown }) {
  if (!error) return null;
  return (
    <div className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">
      {error instanceof Error ? error.message : String(error)}
    </div>
  );
}

export function PageSkeleton() {
  return (
    <div className="mx-auto max-w-6xl space-y-6 px-4 py-8 sm:px-8">
      <Skeleton className="h-7 w-48" />
      <Skeleton className="h-40 w-full rounded-xl" />
      <Skeleton className="h-64 w-full rounded-xl" />
    </div>
  );
}

export function NotAllowed() {
  return (
    <div className="mx-auto max-w-6xl px-4 py-16 sm:px-8">
      <EmptyState
        icon={<ShieldOff />}
        title="You don't have access to this page"
        description="Ask an IAM administrator if you need it."
        action={
          <Link to="/" className="text-sm font-medium text-slate-900 underline underline-offset-4">
            Back to My apps
          </Link>
        }
      />
    </div>
  );
}

// --- pickers ------------------------------------------------------------------

export type Option<T extends string> = { value: T; label: ReactNode; hint?: string; search?: string };

/** Checkbox list with an optional search box (shown when there are many options). */
export function CheckList<T extends string>({
  options,
  value,
  onChange,
  disabled,
  searchable = options.length > 8,
  emptyText = "Nothing to choose from yet.",
}: {
  options: Option<T>[];
  value: T[];
  onChange: (v: T[]) => void;
  disabled?: boolean;
  searchable?: boolean;
  emptyText?: string;
}) {
  const [q, setQ] = useState("");
  if (!options.length) return <p className="text-sm text-slate-500">{emptyText}</p>;
  const needle = q.trim().toLowerCase();
  const shown = needle
    ? options.filter((o) => `${o.search ?? ""} ${o.value} ${o.hint ?? ""}`.toLowerCase().includes(needle))
    : options;
  return (
    <div className="space-y-2">
      {searchable && <SearchInput value={q} onChange={setQ} placeholder="Filter" />}
      <div className="max-h-96 space-y-0.5 overflow-y-auto">
        {shown.map((o) => {
          const checked = value.includes(o.value);
          return (
            <label
              key={o.value}
              className={cx(
                "flex items-start gap-2.5 rounded-lg px-2.5 py-2",
                disabled ? "cursor-default" : "cursor-pointer hover:bg-slate-50",
                checked && "bg-slate-50",
              )}
            >
              <Checkbox
                className="mt-0.5"
                disabled={disabled}
                checked={checked}
                onChange={(e) => onChange(e.target.checked ? [...value, o.value] : value.filter((v) => v !== o.value))}
              />
              <span className="min-w-0 text-sm">
                <span className="text-slate-900">{o.label}</span>
                {o.hint && <span className="block text-xs text-slate-500">{o.hint}</span>}
              </span>
            </label>
          );
        })}
        {!shown.length && <p className="px-2.5 py-2 text-sm text-slate-500">No matches.</p>}
      </div>
    </div>
  );
}

/** Sticky bar shown while a form has unsaved changes. */
export function SaveBar({
  dirty,
  saving,
  onSave,
  onDiscard,
}: {
  dirty: boolean;
  saving?: boolean;
  onSave: () => void;
  onDiscard: () => void;
}) {
  if (!dirty) return null;
  return (
    <div className="sticky bottom-4 z-10 mx-auto flex max-w-xl items-center justify-between gap-4 rounded-xl bg-slate-900 px-4 py-3 text-sm text-white shadow-lg">
      <span>You have unsaved changes</span>
      <div className="flex gap-2">
        <Button
          size="sm"
          variant="ghost"
          className="text-slate-200 hover:bg-slate-800 hover:text-white"
          onClick={onDiscard}
        >
          Discard
        </Button>
        <Button size="sm" variant="secondary" loading={saving} onClick={onSave}>
          Save changes
        </Button>
      </div>
    </div>
  );
}

// --- dialogs ------------------------------------------------------------------

export function Dialog({
  open,
  onClose,
  title,
  description,
  children,
  footer,
}: {
  open: boolean;
  onClose: () => void;
  title: ReactNode;
  description?: ReactNode;
  children?: ReactNode;
  footer?: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    if (!open && d.open) d.close();
  }, [open]);
  return (
    <dialog
      ref={ref}
      onClose={onClose}
      onCancel={onClose}
      className="m-auto w-full max-w-lg rounded-xl bg-white p-0 shadow-xl backdrop:bg-slate-900/40 backdrop:backdrop-blur-[1px]"
    >
      {open && (
        <div>
          <header className="flex items-start justify-between gap-4 px-6 pt-5">
            <div>
              <h2 className="text-base font-semibold text-slate-900">{title}</h2>
              {description && <p className="mt-1 text-sm text-slate-500">{description}</p>}
            </div>
            <button type="button" onClick={onClose} className="rounded p-1 text-slate-400 hover:text-slate-700">
              <X className="h-4 w-4" />
              <span className="sr-only">Close</span>
            </button>
          </header>
          {children && <div className="space-y-4 px-6 py-5">{children}</div>}
          {footer && (
            <footer className="flex justify-end gap-2 rounded-b-xl border-t border-slate-100 bg-slate-50 px-6 py-3">
              {footer}
            </footer>
          )}
        </div>
      )}
    </dialog>
  );
}

/** A dialog whose body is a form; submit runs onSubmit. */
export function FormDialog({
  open,
  onClose,
  title,
  description,
  submitLabel,
  submitting,
  submitDisabled,
  onSubmit,
  children,
}: {
  open: boolean;
  onClose: () => void;
  title: ReactNode;
  description?: ReactNode;
  submitLabel: string;
  submitting?: boolean;
  submitDisabled?: boolean;
  onSubmit: () => void;
  children: ReactNode;
}) {
  return (
    <Dialog open={open} onClose={onClose} title={title} description={description}>
      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          onSubmit();
        }}
      >
        {children}
        <div className="flex justify-end gap-2 pt-2">
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" loading={submitting} disabled={submitDisabled}>
            {submitLabel}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

type ConfirmOptions = { title: string; description?: ReactNode; confirmLabel?: string; danger?: boolean };
const ConfirmContext = createContext<(o: ConfirmOptions) => Promise<boolean>>(async () => false);

/** `const confirm = useConfirm(); if (await confirm({...})) ...` */
export const useConfirm = () => useContext(ConfirmContext);

export function ConfirmProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<(ConfirmOptions & { resolve: (v: boolean) => void }) | null>(null);
  const confirm = useCallback(
    (o: ConfirmOptions) => new Promise<boolean>((resolve) => setState({ ...o, resolve })),
    [],
  );
  const close = (v: boolean) => {
    state?.resolve(v);
    setState(null);
  };
  return (
    <ConfirmContext.Provider value={confirm}>
      {children}
      <Dialog
        open={state !== null}
        onClose={() => close(false)}
        title={state?.title}
        description={state?.description}
        footer={
          <>
            <Button variant="ghost" onClick={() => close(false)}>
              Cancel
            </Button>
            <Button variant={state?.danger ? "danger" : "primary"} onClick={() => close(true)} autoFocus>
              {state?.confirmLabel ?? "Confirm"}
            </Button>
          </>
        }
      />
    </ConfirmContext.Provider>
  );
}

// --- formatting ---------------------------------------------------------------

const toDate = (s: string) => new Date(s.includes("T") ? s : `${s.replace(" ", "T")}Z`);

export const formatDate = (s: string | null | undefined) =>
  s ? toDate(s).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" }) : "—";

export function timeAgo(s: string | null | undefined) {
  if (!s) return "Never";
  const secs = Math.round((Date.now() - toDate(s).getTime()) / 1000);
  const rtf = new Intl.RelativeTimeFormat(undefined, { numeric: "auto" });
  for (const [unit, size] of [
    ["year", 31536000],
    ["month", 2592000],
    ["day", 86400],
    ["hour", 3600],
    ["minute", 60],
  ] as const) {
    if (secs >= size) return rtf.format(-Math.floor(secs / size), unit);
  }
  return "just now";
}

// --- access end dates -----------------------------------------------------------

/** "2027-01-31" from a date input -> end of that day in the viewer's time zone, as ISO. */
export const endOfDay = (dateInput: string) => (dateInput ? new Date(`${dateInput}T23:59:59`).toISOString() : null);

const pad2 = (n: number) => String(n).padStart(2, "0");
/** A local date as "2027-01-31", the form dates travel in between the picker and the forms. */
const ymd = (d: Date) => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
const fromYmd = (s: string) => {
  const [y, m, d] = s.split("-").map(Number);
  return new Date(y, m - 1, d);
};
const addDays = (s: string, n: number) => {
  const d = fromYmd(s);
  d.setDate(d.getDate() + n);
  return ymd(d);
};
/** The same day n months away, or that month's last day when it is shorter. */
const addMonths = (s: string, n: number) => {
  const d = fromYmd(s);
  const day = d.getDate();
  d.setDate(1);
  d.setMonth(d.getMonth() + n);
  d.setDate(Math.min(day, new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate()));
  return ymd(d);
};

/** Stored end date -> "2027-01-31" in the viewer's time zone, the value a DatePicker takes. */
export function toDateInput(s: string | null | undefined) {
  return s ? ymd(toDate(s)) : "";
}

const tomorrow = () => addDays(ymd(new Date()), 1);

/** Shows when access ends; amber in the last 7 days. */
export function ExpiryBadge({ at }: { at: string | null | undefined }) {
  if (!at) return null;
  const d = toDate(at);
  const days = (d.getTime() - Date.now()) / 86_400_000;
  const text =
    days <= 0
      ? "Expired"
      : `Until ${d.toLocaleDateString(undefined, { month: "short", day: "numeric", year: days > 300 ? "numeric" : undefined })}`;
  return (
    <span title={`Access ends ${formatDate(at)}`}>
      <Badge tone={days <= 7 ? "amber" : "slate"}>{text}</Badge>
    </span>
  );
}

// Monday first. 1 January 2024 was a Monday.
const WEEKDAYS = Array.from({ length: 7 }, (_, i) => new Date(2024, 0, 1 + i));

/** A date picker drawn by the portal. `value` and `min` are "2027-01-31"; an empty value means no date. */
export function DatePicker({
  value,
  onChange,
  min,
  placeholder = "Choose a date",
  presets,
  className,
  ...aria
}: {
  value: string;
  onChange: (v: string) => void;
  min?: string;
  placeholder?: string;
  /** Shortcuts under the calendar, as days from today. */
  presets?: { label: string; days: number }[];
  className?: string;
  id?: string;
  "aria-label"?: string;
}) {
  const { id, anchor, pop, open, close } = usePopover();
  const today = ymd(new Date());
  const allowed = (day: string) => !min || day >= min;
  // The day the arrow keys move from, and the month on show.
  const [cursor, setCursor] = useState(today);
  const [view, setView] = useState(today.slice(0, 7));
  const moved = useRef(false);

  // biome-ignore lint/correctness/useExhaustiveDependencies: only when it opens
  useEffect(() => {
    if (!open) return;
    const start = value || (allowed(today) ? today : (min as string));
    setCursor(start);
    setView(start.slice(0, 7));
    moved.current = true;
  }, [open]);
  // Focus follows the arrow keys, and goes to the chosen day on opening; the month buttons keep theirs.
  // biome-ignore lint/correctness/useExhaustiveDependencies: `moved` says when
  useEffect(() => {
    if (!open || !moved.current) return;
    // Until that day is drawn, `moved` stays set: on opening, this first runs with the previous day.
    const day = pop.current?.querySelector<HTMLButtonElement>(`[data-day="${cursor}"]:enabled`);
    if (!day) return;
    moved.current = false;
    day.focus();
  }, [open, cursor, view]);

  const first = fromYmd(`${view}-01`);
  const days = new Date(first.getFullYear(), first.getMonth() + 1, 0).getDate();
  const blanks = (first.getDay() + 6) % 7;
  const cells = Array.from({ length: Math.ceil((blanks + days) / 7) * 7 }, (_, i) =>
    i < blanks || i >= blanks + days ? null : i - blanks + 1,
  );
  const inView = cursor.startsWith(view);
  const tabStop = inView ? cursor : `${view}-01`;

  const go = (day: string) => {
    const to = allowed(day) ? day : (min as string);
    setCursor(to);
    setView(to.slice(0, 7));
    moved.current = true;
  };
  const choose = (day: string) => {
    onChange(day);
    close();
  };
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const from = inView ? cursor : tabStop;
    const weekday = (fromYmd(from).getDay() + 6) % 7;
    const to = {
      ArrowLeft: addDays(from, -1),
      ArrowRight: addDays(from, 1),
      ArrowUp: addDays(from, -7),
      ArrowDown: addDays(from, 7),
      Home: addDays(from, -weekday),
      End: addDays(from, 6 - weekday),
      PageUp: addMonths(from, -1),
      PageDown: addMonths(from, 1),
    }[e.key];
    if (!to) return;
    e.preventDefault();
    go(to);
  };

  const nav = cx(
    "rounded-lg p-1.5 text-slate-500 hover:bg-slate-100 hover:text-slate-900 disabled:opacity-30",
    focusRing,
  );
  const prevMonth = addMonths(`${view}-01`, -1).slice(0, 7);
  return (
    <span className={cx("relative block", className)}>
      <button
        {...aria}
        ref={anchor}
        type="button"
        aria-haspopup="dialog"
        aria-expanded={open}
        popoverTarget={id}
        className={cx(field, "flex items-center gap-2 text-left", !value && "text-slate-500")}
      >
        <Calendar className="h-4 w-4 shrink-0 text-slate-400" />
        <span className="truncate">
          {value ? fromYmd(value).toLocaleDateString(undefined, { dateStyle: "medium" }) : placeholder}
        </span>
      </button>
      {/* biome-ignore lint/a11y/useKeyWithClickEvents: the click handler only stops a wrapping label */}
      <div
        ref={pop}
        id={id}
        popover="auto"
        role="dialog"
        aria-label="Choose a date"
        style={{ visibility: "hidden" }}
        // Inside a <label>, a click here would otherwise count as a click on the button.
        onClick={(e) => e.preventDefault()}
        className={cx(popoverPanel, "w-72 p-3")}
      >
        {open && (
          <>
            <div className="flex items-center justify-between">
              <button
                type="button"
                className={nav}
                disabled={!!min && prevMonth < min.slice(0, 7)}
                onClick={() => setView(prevMonth)}
              >
                <ChevronLeft className="h-4 w-4" />
                <span className="sr-only">Previous month</span>
              </button>
              <span className="text-sm font-semibold text-slate-900" aria-live="polite">
                {first.toLocaleDateString(undefined, { month: "long", year: "numeric" })}
              </span>
              <button type="button" className={nav} onClick={() => setView(addMonths(`${view}-01`, 1).slice(0, 7))}>
                <ChevronRight className="h-4 w-4" />
                <span className="sr-only">Next month</span>
              </button>
            </div>
            {/* biome-ignore lint/a11y/noStaticElementInteractions: arrow keys move between the day buttons */}
            <div className="mt-2 grid grid-cols-7 gap-y-0.5 text-center" onKeyDown={onKeyDown}>
              {WEEKDAYS.map((d) => (
                <span key={d.getDay()} className="py-1 text-xs font-medium text-slate-400" aria-hidden>
                  {d.toLocaleDateString(undefined, { weekday: "short" }).slice(0, 2)}
                </span>
              ))}
              {cells.map((n, i) => {
                // biome-ignore lint/suspicious/noArrayIndexKey: blank cells of a fixed grid
                if (!n) return <span key={i} className="h-9" />;
                const day = `${view}-${pad2(n)}`;
                const chosen = day === value;
                return (
                  <button
                    key={day}
                    type="button"
                    data-day={day}
                    tabIndex={day === tabStop ? 0 : -1}
                    disabled={!allowed(day)}
                    aria-label={fromYmd(day).toLocaleDateString(undefined, { dateStyle: "full" })}
                    aria-pressed={chosen}
                    aria-current={day === today ? "date" : undefined}
                    onClick={() => choose(day)}
                    className={cx(
                      "mx-auto flex h-9 w-9 items-center justify-center rounded-lg text-sm tabular-nums disabled:text-slate-300",
                      focusRing,
                      chosen ? "bg-slate-900 font-semibold text-white" : "text-slate-700 enabled:hover:bg-slate-100",
                      !chosen && day === today && "font-semibold text-slate-900 ring-1 ring-slate-300 ring-inset",
                    )}
                  >
                    {n}
                  </button>
                );
              })}
            </div>
            {presets && (
              <div className="mt-2 flex flex-wrap gap-1.5 border-slate-100 border-t pt-3">
                {presets.map((p) => (
                  <button
                    key={p.label}
                    type="button"
                    onClick={() => choose(addDays(today, p.days))}
                    className={cx(
                      "rounded-md px-2 py-1 text-xs font-medium text-slate-600 ring-1 ring-slate-200 hover:bg-slate-50 hover:text-slate-900",
                      focusRing,
                    )}
                  >
                    {p.label}
                  </button>
                ))}
              </div>
            )}
          </>
        )}
      </div>
    </span>
  );
}

const EXPIRY_PRESETS = [
  { label: "In 30 days", days: 30 },
  { label: "In 90 days", days: 90 },
  { label: "In 1 year", days: 365 },
];

/** Optional end date: empty means no end date. */
export function ExpiryInput({ value, onChange, id }: { value: string; onChange: (v: string) => void; id?: string }) {
  return (
    <span className="flex items-center gap-2">
      <DatePicker
        id={id}
        min={tomorrow()}
        value={value}
        onChange={onChange}
        placeholder="No end date"
        presets={EXPIRY_PRESETS}
        className="w-48"
      />
      {value && (
        <Button type="button" size="sm" variant="ghost" onClick={() => onChange("")}>
          No end date
        </Button>
      )}
    </span>
  );
}

// --- sign-in activity -------------------------------------------------------------

export type Activity = {
  id: string;
  at: string;
  label: string;
  outcome: "ok" | "fail" | "info";
  app: string | null;
  user: string | null;
  userId: string | null;
  description: string | null;
  ip: string | null;
  place: string | null;
};

export function ActivityList({
  items,
  loading,
  show,
}: {
  items: Activity[] | undefined;
  loading?: boolean;
  /** Which column names the subject: the app (on a user page) or the person (on an app page). */
  show: "app" | "user";
}) {
  return (
    <Table
      head={["When", show === "app" ? "Application" : "Person", "Event", "Where"]}
      loading={loading}
      empty={<p className="px-5 py-6 text-sm text-slate-500">No sign-in events in Auth0's log retention window.</p>}
    >
      {items?.map((a) => (
        <tr key={a.id}>
          <Td className="whitespace-nowrap text-slate-500">
            <span title={formatDate(a.at)}>{timeAgo(a.at)}</span>
          </Td>
          <Td className="max-w-48 truncate">{(show === "app" ? a.app : a.user) ?? "—"}</Td>
          <Td>
            <span title={a.description ?? undefined}>
              <Badge tone={a.outcome === "ok" ? "green" : a.outcome === "fail" ? "red" : "slate"}>{a.label}</Badge>
            </span>
            {a.outcome === "fail" && a.description && (
              <span className="mt-1 block max-w-80 truncate text-xs text-slate-500">{a.description}</span>
            )}
          </Td>
          <Td className="whitespace-nowrap text-xs text-slate-500">
            {[a.place, a.ip].filter(Boolean).join(" · ") || "—"}
          </Td>
        </tr>
      ))}
    </Table>
  );
}

/** A value in a grey pill with a copy button (client ids, secrets). */
export function CopyValue({ value }: { value: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <span className="inline-flex max-w-full items-center gap-2 rounded-lg bg-slate-100 py-1 pl-2.5 pr-1">
      <code className="truncate font-mono text-xs">{value}</code>
      <button
        type="button"
        title="Copy"
        className="rounded p-1 text-slate-500 hover:bg-white hover:text-slate-900"
        onClick={async () => {
          await navigator.clipboard.writeText(value);
          setCopied(true);
          setTimeout(() => setCopied(false), 1500);
        }}
      >
        {copied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
      </button>
    </span>
  );
}
