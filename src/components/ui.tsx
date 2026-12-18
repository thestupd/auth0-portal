import { Link } from "@tanstack/react-router";
import { Check, ChevronRight, Copy, Loader2, Search, ShieldOff, X } from "lucide-react";
import {
  type ButtonHTMLAttributes,
  createContext,
  type InputHTMLAttributes,
  type ReactNode,
  type SelectHTMLAttributes,
  type TextareaHTMLAttributes,
  useCallback,
  useContext,
  useEffect,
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
export const Select = (p: SelectHTMLAttributes<HTMLSelectElement>) => (
  <select {...p} className={cx(field, p.className)} />
);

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
              <input
                type="checkbox"
                className="mt-0.5 h-4 w-4 accent-slate-900"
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

/** Stored end date -> value for <input type="date"> (viewer's local date). */
export function toDateInput(s: string | null | undefined) {
  if (!s) return "";
  const d = toDate(s);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

const tomorrow = () => toDateInput(new Date(Date.now() + 86_400_000).toISOString());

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

/** Optional end date: empty means no end date. */
export function ExpiryInput({ value, onChange, id }: { value: string; onChange: (v: string) => void; id?: string }) {
  return (
    <span className="flex items-center gap-2">
      <Input
        id={id}
        type="date"
        min={tomorrow()}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className="w-44"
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
