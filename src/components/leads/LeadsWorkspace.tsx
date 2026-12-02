"use client";

/**
 * The unified leads workspace — one screen replacing the old Active / New /
 * Closed routes.
 *
 * Two panes: a fixed-width list on the left, the lead detail on the right.
 * Both are fixed frames; only the list body and the detail's tab body scroll,
 * so nothing reflows as you move between leads.
 *
 * Below `lg` there isn't room for two panes, so the detail takes over the
 * frame and the header grows a back arrow. Selection state is identical in
 * both layouts — only the presentation differs.
 */

import { useMemo, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useAuth } from "@/context/AuthContext";
import { useIsMobile } from "@/hooks/useIsMobile";
import { usePagination } from "@/hooks/usePagination";
import { MobileLeads } from "@/components/mobile/MobileLeads";
import { useProtectedRoute } from "@/hooks/useProtectedRoute";
import { useLeads, type Lead } from "@/hooks/useLeads";
import { useEmployees, useSubAdmins } from "@/hooks/useEmployees";
import { resolveRange, formatBusinessDateTime } from "@/lib/dates";
import {
  LEAD_FILTER_LABELS,
  filterOrderFor,
  urgentFilterFor,
  matchesLeadFilter,
  countByFilter,
  parseFilterParam,
  type LeadFilterKey,
  type WorkspaceRole,
} from "@/lib/leadBuckets";
import { initialsOf, avatarRingColor } from "@/lib/leadDisplay";
import { pipelineStage } from "@/lib/pipelineStage";
import { describeLeadSource } from "@/lib/leadSource";
import { filterBySource, sourceOptions } from "@/lib/dataBankAssigned";
import { isStageFilter } from "@/lib/leadBuckets";
import { STAGE_TONES, StageIcon, StagePill } from "./StageChrome";
import { useOpenedLeads } from "@/hooks/useOpenedLeads";
import { LEAD_STATUS_LABELS } from "@/lib/leadStatus";
import { FullPageSpinner, Banner } from "@/components/admin/AdminShared";
import { LeadWindowNotice } from "@/components/leads/LeadWindowNotice";
import { AssignModal } from "@/components/admin/AssignModal";
import { LeadDetailPane } from "./LeadDetailPane";
import { PersonalLeadModal } from "./PersonalLeadModal";
import { WorkspaceEmpty } from "./WorkspaceEmpty";
import { Pager } from "@/components/employees/DossierControls";
import { Search, SlidersHorizontal, Database, ChevronLeft, Check, X, UserPlus } from "lucide-react";

/**
 * What each role may do from this screen.
 *
 * Presentation only — the server actions and Firestore rules enforce all of
 * this independently. Hiding a control the backend would reject anyway just
 * keeps an employee from being offered a button that cannot work.
 *
 * Employees keep everything their job needs: accepting a lead, logging
 * follow-ups, moving the pipeline stage and recording a won deal. What they
 * don't get is pipeline administration — creating leads and reassigning owners,
 * both of which are admin decisions (PRD BR-4/BR-5).
 */
const CAPABILITIES = {
  admin: { canCreateLead: true, canReassign: true },
  employee: { canCreateLead: false, canReassign: false },
  // A sub admin runs a team: they hand out and re-route leads inside it, but
  // manual lead entry still belongs in the Data Bank for everyone.
  subadmin: { canCreateLead: false, canReassign: true },
} as const satisfies Record<WorkspaceRole, { canCreateLead: boolean; canReassign: boolean }>;

/**
 * Row shading by read state: a list you can skim and see what you have not
 * looked at yet.
 *
 * Three tones on one teal ramp, dark to light — **selected** is the deepest so
 * the row you are reading is unmistakable, **unopened** sits in the middle so
 * untouched work still has weight, and **opened** recedes almost to the panel's
 * own white. Ordering them that way means the eye lands on new work first and
 * on the current row instantly, with everything already handled falling back.
 *
 * Inline, not Tailwind arbitrary values — see the note in `StageChrome`.
 */
const ROW_TONES = {
  selected: { background: "var(--rule-2)", border: "var(--brand)" },
  unopened: { background: "var(--brand-wash)", border: "var(--rule-2)" },
  opened: { background: "var(--card)", border: "var(--rule)" },
} as const;

/**
 * @param workspaceRole Which product this is: the admin console or an
 *   employee's own pipeline. It decides the data scope, the chip set and which
 *   write actions are offered — see `CAPABILITIES` below.
 * @param basePath The route this workspace lives at, so the filter chips write
 *   back to the right URL.
 */
/**
 * An optional restriction on which leads the workspace shows.
 *
 * A Client folder is a *view* of the pipeline, not a second pipeline — so
 * rather than a second leads screen with a second detail pane, the folder
 * renders **this** component with its own set of lead ids. Same list, same
 * chips, same `LeadDetailPane`, same actions, same everything: there is one
 * lead screen in this product and this is it.
 *
 * `title` replaces the panel heading ("All leads") with the folder's name, and
 * `backHref` puts a way out where the folder list is.
 */
export interface LeadScope {
  /** Only these leads. An empty set shows an empty folder, not the pipeline. */
  leadIds: Set<string>;
  title: string;
  subtitle?: string;
  backHref?: string;
  /**
   * Leads in the scope that the pipeline window does not hold, fetched by id by
   * whoever built the scope (`useLeadsByIds`).
   *
   * A scoped workspace's membership is decided elsewhere and is not a function
   * of how many leads exist, so it must not silently lose the ones that fall
   * outside the window — which is exactly what showed 14 clients in a folder of
   * 34 on 2026-09-23. Normally empty, because the window now covers the whole
   * pipeline up to its ceiling.
   */
  extraLeads?: Lead[];
}

export function LeadsWorkspace({
  workspaceRole,
  basePath,
  scope,
}: {
  workspaceRole: WorkspaceRole;
  basePath: string;
  scope?: LeadScope;
}) {
  const { role, managerKind, user, loading: authLoading, getIdToken } = useAuth();
  useProtectedRoute([workspaceRole]);
  const router = useRouter();
  const searchParams = useSearchParams();

  // Both managing roles get the roster control; a sub admin's copy of it is
  // scoped to their own team by the hook, not trimmed afterwards.
  const isManager = workspaceRole === "admin" || workspaceRole === "subadmin";
  const roleReady = role === workspaceRole;
  // Phones get the design's own leads screen, not this two-pane one squeezed.
  const isMobile = useIsMobile();

  // An **HR manager runs the pipeline for the whole company** (§13): they read
  // every lead and may hand any of them to any active employee, whatever team
  // that employee is on. A Sales manager stays on their own team. The Security
  // Rules carry the same distinction, so this widens what is *asked for*, never
  // what is permitted — an unscoped query from a Sales manager is refused.
  const companyWide = workspaceRole === "subadmin" && managerKind === "HR";

  // Admins read the whole pipeline; employees are scoped to their own uid, which
  // Security Rules enforce independently of anything this component does.
  // `truncated` says the window came back full, so there are probably older
  // leads it does not hold — and when this workspace is `scope`d to a folder,
  // those leads are members the folder will silently fail to show.
  const { leads, loading: leadsLoading, error: leadsError, truncated } = useLeads(
    roleReady ? workspaceRole : null,
    user?.uid,
    companyWide
  );
  // The roster and campaign list are admin-only reads — requesting them as an
  // employee would just earn a permission-denied banner.
  const { employees, error: employeesError } = useEmployees(isManager && roleReady, {
    role: workspaceRole,
    uid: user?.uid,
    companyWide,
  });

  /*
    **Managers are assignable, and only the admin and HR may do it.** Read only
    for them — a Sales manager subscribing to the roster of their peers is the
    cross-team visibility §22 forbids, and the list would be offered to nobody
    anyway since the server refuses it.
  */
  const canAssignSideways = workspaceRole === "admin" || companyWide;
  const { subAdmins } = useSubAdmins(canAssignSideways && roleReady);

  const [query, setQuery] = useState("");
  // `?lead=` opens one lead on arrival — the WhatsApp monitor links a chat to its lead this way.
  const [selectedId, setSelectedId] = useState<string | null>(() => searchParams.get("lead"));
  // Read state is per-person and per-browser — see the hook for why it is not
  // a field on the lead.
  const { isOpened, markOpened } = useOpenedLeads(user?.uid);
  const [assigningLead, setAssigningLead] = useState<Lead | null>(null);
  const [personalOpen, setPersonalOpen] = useState(false);
  const [banner, setBanner] = useState<{ tone: "error" | "success"; text: string } | null>(null);

  // The URL is the single source of truth for the chip — derived, never mirrored
  // into local state. That keeps the retired routes' deep links, the back
  // button and a page refresh all consistent for free.
  const filter: LeadFilterKey = parseFilterParam(searchParams.get("filter"), workspaceRole);
  const chips = filterOrderFor(workspaceRole);
  const urgentChip = urgentFilterFor(workspaceRole);

  /**
   * Which origin the list is narrowed to — `Data Bank (GFS)`, `Meta Ads (…)` —
   * as the exact string each row prints. In the URL beside `filter`, so it
   * survives a refresh and the back button like the chip does.
   */
  const source = searchParams.get("source");
  const [sourcesOpen, setSourcesOpen] = useState(false);
  const selectSource = (next: string | null) => {
    const params = new URLSearchParams(Array.from(searchParams.entries()));
    if (next) params.set("source", next);
    else params.delete("source");
    const qs = params.toString();
    router.replace(qs ? `${basePath}?${qs}` : basePath, { scroll: false });
    setSourcesOpen(false);
  };

  const selectFilter = (next: LeadFilterKey) => {
    const params = new URLSearchParams(Array.from(searchParams.entries()));
    if (next === "ALL") params.delete("filter");
    else params.set("filter", next.toLowerCase());
    const qs = params.toString();
    router.replace(qs ? `${basePath}?${qs}` : basePath, { scroll: false });
  };

  /**
   * The roster is an admin-only read, so an employee has no names to look up —
   * but every lead they can see is their own, which is more useful to say than
   * a bare "Assigned".
   */
  const employeeName = (uid: string | null | undefined, lead?: { assigneeName?: string | null }) => {
    if (!uid) return undefined;
    if (uid === user?.uid) return "You";
    // The roster, then the name denormalised onto the lead at assignment. An
    // employee's own workspace has no roster to read — Security Rules refuse
    // it — so without that fallback their rows would say "Unassigned".
    return employees.find((e) => e.uid === uid)?.name ?? lead?.assigneeName ?? undefined;
  };

  // Resolving the Karachi day boundary does Intl formatting, which is far too
  // costly to repeat per row on every keystroke — so it is resolved once per
  // mount. A session left open across midnight keeps yesterday's boundary until
  // the next navigation, which is the right trade for a workday tool.
  const todayRange = useMemo(() => resolveRange("TODAY"), []);

  /**
   * The folder's leads, when the workspace is scoped to one. Applied before
   * search so every count on the screen describes the folder, not the
   * pipeline behind it.
   */
  const inScope = useMemo(() => {
    if (!scope) return leads;
    const within = leads.filter((lead) => scope.leadIds.has(lead.id));
    if (!scope.extraLeads?.length) return within;
    // The window's own rows win: they are the live subscription, and a lead is
    // only fetched by id *because* the window lacks it, so a collision can only
    // be a snapshot arriving from both at once.
    const have = new Set(within.map((lead) => lead.id));
    return within.concat(
      scope.extraLeads.filter((lead) => scope.leadIds.has(lead.id) && !have.has(lead.id))
    );
  }, [leads, scope]);

  /** Every origin present, with counts, for the source picker. */
  const sources = useMemo(() => sourceOptions(inScope, describeLeadSource), [inScope]);

  /** Narrowed to one source before search, so the chips count that source. */
  const fromSource = useMemo(
    () => filterBySource(inScope, source, describeLeadSource),
    [inScope, source]
  );

  /** Search first; the chip counts describe what the current search matched. */
  const searched = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return fromSource;
    return fromSource.filter((lead) =>
      [lead.name, lead.phone, lead.email, lead.city, lead.id]
        .filter(Boolean)
        .join(" ")
        .toLowerCase()
        .includes(q)
    );
  }, [fromSource, query]);

  const counts = useMemo(
    () => countByFilter(searched, todayRange, workspaceRole),
    [searched, todayRange, workspaceRole]
  );

  const visible = useMemo(
    () => searched.filter((lead) => matchesLeadFilter(lead, filter, todayRange, workspaceRole)),
    [searched, filter, todayRange, workspaceRole]
  );

  // 15 rows a page. The panel is 372px wide, so a long roster otherwise builds
  // a scroll container hundreds of rows deep for a list nobody reads past the
  // first screen of.
  const leadPages = usePagination(visible, 15);

  // Always read the selected lead back out of the live array so Firestore
  // updates (status change, new follow-up) reach the open pane immediately.
  //
  // Resolved against every lead rather than the visible ones on purpose: when
  // you close a deal while the Active chip is up, the lead leaves the list but
  // the pane should stay open on its new deal record, not blank out mid-action.
  // A lead deleted upstream drops to null here on its own.
  const selected = selectedId ? (inScope.find((l) => l.id === selectedId) ?? null) : null;

  if (isMobile)
    return <MobileLeads workspaceRole={workspaceRole} basePath={basePath} scope={scope} />;

  if (authLoading || leadsLoading) return <FullPageSpinner />;

  const showDetailOnMobile = selected !== null;

  return (
    // Full-bleed: cancels the <main> padding so the panes meet the chrome the
    // way they do in the design.
    <div className="leads-shell -m-6 grid grid-cols-1 overflow-hidden bg-[var(--paper)] text-[var(--ink)] md:-m-8 lg:grid-cols-[372px_1fr]">
      {/* ================================================================= */}
      {/* Left — lead list                                                  */}
      {/* ================================================================= */}
      <section
        className={`min-w-0 flex-col border-r border-[var(--rule)] bg-[var(--card)] ${
          showDetailOnMobile ? "hidden min-h-0 lg:flex" : "flex min-h-0"
        }`}
        aria-label={scope?.title ?? "All leads"}
      >
        {/*
          `min-h` matches the detail header's height (46px avatar + 2×16px
          padding) so the two teal bars form one continuous band across the top
          instead of stepping down at the divider.

          The explicit `text-white` on the <h1> is load-bearing: @layer base
          gives every heading its own `color`, and a colour set on the element
          beats the one inherited from this teal parent.
        */}
        <div className="flex min-h-[78px] shrink-0 items-center justify-between gap-3 bg-[var(--brand-2)] px-5 py-3.5 text-white">
          {/* The folder's name when scoped, clamped to two lines rather than
              truncated: "ALL LEADS" always fits, but a folder name is the one
              thing on this bar that has to be readable. */}
          <div className="min-w-0">
            <h1
              className="text-base font-medium tracking-[1.2px] text-white"
              style={
                scope
                  ? {
                      display: "-webkit-box",
                      WebkitLineClamp: 2,
                      WebkitBoxOrient: "vertical",
                      overflow: "hidden",
                      letterSpacing: "0.4px",
                    }
                  : undefined
              }
            >
              {scope ? scope.title.toUpperCase() : "ALL LEADS"}
            </h1>
            {scope?.subtitle && (
              <p className="mt-0.5 truncate text-[11.5px] text-white/80">{scope.subtitle}</p>
            )}
          </div>
          {/*
            Manual entry has moved to the Data Bank. This pipeline is now
            inbound work only — Meta Ads intake, plus anything promoted out of
            a cold list — so the button that used to seed it by hand points at
            where that job lives instead.
          */}
          {/* Out of a folder, back to the folder list it came from. */}
          {scope?.backHref && (
            <Link
              href={scope.backHref}
              className="inline-flex shrink-0 items-center gap-1.5 rounded-full bg-white/15 py-1.5 pr-3.5 pl-3 text-[12.5px] text-white transition-colors hover:bg-white/25 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white"
            >
              <ChevronLeft size={14} />
              <span>Folders</span>
            </Link>
          )}
          {/* An employee's own lead, filed under a Data Bank folder. */}
          {!scope && workspaceRole === "employee" && (
            <button
              onClick={() => setPersonalOpen(true)}
              className="inline-flex shrink-0 items-center gap-1.5 rounded-full bg-white py-1.5 pr-3.5 pl-3 text-[12.5px] text-[var(--brand)] transition-colors hover:bg-[var(--brand-wash)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white"
            >
              <UserPlus size={13} />
              <span>Personal lead</span>
            </button>
          )}
          {!scope && CAPABILITIES[workspaceRole].canCreateLead && (
            <Link
              href="/admin/data-bank"
              className="inline-flex items-center gap-1.5 rounded-full bg-white/15 py-1.5 pr-3.5 pl-3 text-[12.5px] text-white transition-colors hover:bg-white/25 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white"
            >
              <Database size={13} />
              <span>Data Bank</span>
            </Link>
          )}
        </div>

        {/* Search — 16px / 18px / 10px, per the design */}
        <div className="flex shrink-0 items-center gap-2.5 px-[18px] pt-4 pb-2.5">
          <div className="flex flex-1 items-center gap-2 rounded-md border border-[var(--rule)] bg-[var(--paper-2)] px-3 py-2 focus-within:border-[var(--brand-2)] focus-within:ring-2 focus-within:ring-[var(--brand-2)]/15">
            <Search size={16} className="shrink-0 text-[var(--ink-3)]" />
            <input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search Data"
              aria-label="Search leads by name, phone, email, city or ID"
              className="min-w-0 flex-1 bg-transparent text-[13.5px] text-[var(--ink)] outline-none placeholder:text-[var(--ink-3)]"
            />
          </div>
          {/* The source picker — every origin on this list, with counts. */}
          <button
            onClick={() => setSourcesOpen((open) => !open)}
            aria-expanded={sourcesOpen}
            aria-label={source ? `Source: ${source}. Change source` : "Filter by source"}
            title="Filter by source"
            className={`flex h-[38px] w-[38px] shrink-0 items-center justify-center rounded-md border transition-colors ${
              source || sourcesOpen
                ? "border-[var(--brand-2)] bg-[var(--brand-2)] text-white"
                : "border-[var(--rule)] bg-[var(--paper-2)] text-[var(--ink-2)] hover:border-[var(--brand-edge)]"
            }`}
          >
            <SlidersHorizontal size={17} />
          </button>
        </div>

        {sourcesOpen && (
          <div className="shrink-0 px-[18px] pb-2.5">
            <ul
              className="teal-scrollbar max-h-[260px] overflow-y-auto rounded-md border border-[var(--rule)] bg-white py-1"
              aria-label="Filter by source"
            >
              {[{ key: null as string | null, count: inScope.length }, ...sources].map((option) => {
                const active = source === option.key;
                return (
                  <li key={option.key ?? "all"}>
                    <button
                      onClick={() => selectSource(option.key)}
                      className={`flex w-full items-center gap-2.5 px-3 py-2 text-left text-[13px] transition-colors ${
                        active ? "bg-[var(--brand-wash)] text-[var(--brand-dk)]" : "text-[var(--ink)] hover:bg-[var(--brand-wash)]"
                      }`}
                    >
                      <span className="flex w-4 shrink-0 justify-center">
                        {active && <Check size={14} className="text-[var(--brand)]" />}
                      </span>
                      <span className="min-w-0 flex-1 truncate">{option.key ?? "All sources"}</span>
                      <span className="rounded-full bg-[var(--paper-2)] px-2 py-px text-[11.5px] tabular-nums text-[var(--brand)]">
                        {option.count.toLocaleString()}
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          </div>
        )}

        {/* The source in force, named, with a way out — a filter nobody can
            see is one people assume is not there. */}
        {source && !sourcesOpen && (
          <div className="flex shrink-0 px-[18px] pb-1">
            <button
              onClick={() => selectSource(null)}
              className="inline-flex max-w-full items-center gap-1.5 rounded-full bg-[var(--brand-wash)] py-1 pr-2 pl-3 text-[12px] text-[var(--brand-dk)] transition-colors hover:bg-[var(--brand-edge)]"
              aria-label={`Clear source filter ${source}`}
            >
              <span className="truncate">{source}</span>
              <X size={13} className="shrink-0" />
            </button>
          </div>
        )}

        {/* Filter chips */}
        {/*
          The design carried four chips in this 372px panel; merging the routes
          makes five. Chips are tightened to fit one row at the design width,
          and `flex-wrap` guarantees that at any zoom or font size they wrap
          rather than clip — a filter the user cannot see is a filter that does
          not exist.
        */}
        <div
          className="flex shrink-0 flex-wrap items-center gap-2 px-[18px] pt-1.5 pb-3.5"
          role="tablist"
          aria-label="Filter leads"
        >
          {chips.map((key) => {
            const active = key === filter;
            const count = counts[key];
            // The four pipeline stages are a different axis from the workflow
            // chips, so when
            // one is active it wears its own colour rather than the shared
            // teal — the list below is filtered by temperature, and the chip
            // row should say which kind of cut is in force.
            const tone = isStageFilter(key) ? STAGE_TONES[key] : null;
            return (
              <button
                key={key}
                role="tab"
                aria-selected={active}
                onClick={() => selectFilter(key)}
                style={
                  active && tone
                    ? { background: tone.solid, borderColor: tone.solid, color: tone.onSolid }
                    : !active && tone
                      ? { color: tone.softText, borderColor: tone.softBorder }
                      : undefined
                }
                className={`relative inline-flex shrink-0 items-center gap-1.5 rounded-full border px-2.5 py-2 text-[12.5px] transition-colors ${
                  active
                    ? "border-[var(--brand-2)] bg-[var(--brand-2)] text-white"
                    : "border-[var(--rule-2)] bg-white text-[var(--ink-2)] hover:border-[var(--brand-edge)]"
                }`}
              >
                {tone && isStageFilter(key) && <StageIcon stage={key} size={12} />}
                <span>{LEAD_FILTER_LABELS[key]}</span>
                {/* Only the action bucket is badged — awaiting-acceptance for
                    an employee. The admin row has no such chip since New was
                    removed, so `urgentChip` is null there. */}
                {key === urgentChip && count > 0 && (
                  <span className="absolute -top-2 -right-2 flex h-[22px] min-w-[22px] items-center justify-center rounded-full bg-[var(--bad)] px-1.5 text-[11px] text-white">
                    {count}
                  </span>
                )}
              </button>
            );
          })}
        </div>

        {/* Errors */}
        {(leadsError || employeesError || banner) && (
          <div className="shrink-0 px-4 pb-2">
            {truncated && (
              <LeadWindowNotice subject={scope ? "This folder's leads" : "This list"} />
            )}
            {leadsError && <Banner tone="error" text={leadsError} />}
            {employeesError && <Banner tone="error" text={employeesError} />}
            {banner && <Banner tone={banner.tone} text={banner.text} onDismiss={() => setBanner(null)} />}
          </div>
        )}

        {/* Rows */}
        <div className="teal-scrollbar flex min-h-0 flex-1 flex-col gap-2.5 overflow-y-auto px-3.5 pb-5">
          {visible.length === 0 ? (
            <p className="px-3 py-10 text-center text-[13px] text-[var(--ink-3)]">
              {query.trim()
                ? `No leads match “${query.trim()}”.`
                : "No leads in this filter yet."}
            </p>
          ) : (
            leadPages.items.map((lead, index) => {
              const active = lead.id === selectedId;
              const seen = isOpened(lead.id);
              const tone = ROW_TONES[active ? "selected" : seen ? "opened" : "unopened"];
              const stage = pipelineStage(lead);
              return (
                <button
                  key={lead.id}
                  onClick={() => {
                    setSelectedId(lead.id);
                    markOpened(lead.id);
                  }}
                  aria-current={active ? "true" : undefined}
                  style={{
                    // Stagger only the first screenful; beyond that the delay
                    // would outlast the scroll and rows would appear to lag.
                    animationDelay: `${Math.min(index, 12) * 35}ms`,
                    background: tone.background,
                    borderColor: tone.border,
                  }}
                  className="animate-lead-row grid w-full grid-cols-[44px_1fr_auto] items-center gap-3 rounded-lg border px-3.5 py-3 text-left transition-colors hover:border-[var(--brand-edge)]"
                >
                  <span
                    className="flex h-11 w-11 items-center justify-center rounded-full border-2 bg-white text-[13.5px] font-medium text-[var(--ink-2)]"
                    style={{ borderColor: avatarRingColor(lead.status) }}
                    aria-hidden
                  >
                    {initialsOf(lead.name)}
                  </span>

                  <span className="min-w-0">
                    <span className="flex min-w-0 items-center gap-1.5">
                      {/* Shading alone would carry the read state on colour
                          only — this dot, and the text below it, give it a
                          second and a third form. */}
                      {!seen && !active && (
                        <span
                          className="h-[7px] w-[7px] shrink-0 rounded-full"
                          style={{ background: "var(--brand)" }}
                          aria-hidden
                        />
                      )}
                      <span className="truncate text-sm font-medium text-[var(--ink)]">{lead.name}</span>
                      {!seen && !active && <span className="sr-only">(not opened yet)</span>}
                    </span>
                    {/*
                      The design shows the lead ID here. The status rides along
                      because the avatar ring encodes it as colour, and colour
                      must never be the only signal — and on a merged list the
                      stage is the whole point of the filter chips.
                    */}
                    <span className="mt-0.5 block truncate text-[11.5px] text-[var(--ink-3)]">
                      {/* Full id, visually ellipsised — a hard slice would render a
                          plausible-but-wrong id that someone could quote. */}
                      {LEAD_STATUS_LABELS[lead.status] ?? lead.status} · {lead.id}
                    </span>
                    {/* The exact origin, folder and all (§1), and who is on it
                        (§7). Both are questions asked while scanning the list,
                        not after opening a lead. */}
                    <span
                      className="mt-0.5 block truncate text-[11px] text-[var(--ink-3)]"
                      title={`${describeLeadSource(lead)} · ${employeeName(lead.assignedUserId, lead) ?? "Unassigned"}`}
                    >
                      {describeLeadSource(lead)}
                      {" · "}
                      <span className={lead.assignedUserId ? "text-[var(--ink-2)]" : "text-[var(--warn)]"}>
                        {employeeName(lead.assignedUserId, lead) ?? "Unassigned"}
                      </span>
                    </span>
                  </span>

                  <span className="flex flex-col items-end gap-1.5">
                    <span className="text-right text-[11.5px] leading-tight text-[var(--ink-2)]">
                      {formatBusinessDateTime(lead.createdAt)}
                    </span>
                    <span className="flex items-center gap-1.5">
                      {stage.value && <StagePill stage={stage.value} manual={stage.manual} />}
                      <span
                        title={`${lead.followUpCount ?? 0} follow-ups logged`}
                        className="flex h-5 min-w-5 items-center justify-center rounded-full bg-[var(--brand-2)] px-1 text-[11px] text-white"
                      >
                        {lead.followUpCount ?? 0}
                      </span>
                    </span>
                  </span>
                </button>
              );
            })
          )}

          <div className="px-1">
            <Pager pagination={leadPages} variant="web" noun="leads" />
          </div>
        </div>
      </section>

      {/* ================================================================= */}
      {/* Right — detail                                                    */}
      {/* ================================================================= */}
      <section
        className={`min-h-0 min-w-0 overflow-hidden ${showDetailOnMobile ? "block" : "hidden lg:block"}`}
        aria-label="Lead detail"
      >
        {selected ? (
          // Keying on the lead id remounts the pane per selection: tab, banner
          // and draft deal form reset themselves, and the slide-in animation
          // replays — all without a single synchronising effect.
          <LeadDetailPane
            key={selected.id}
            lead={selected}
            onClose={() => setSelectedId(null)}
            userRole={workspaceRole}
            getIdToken={getIdToken}
            assigneeName={employeeName(selected.assignedUserId)}
            onReassignRequest={
              CAPABILITIES[workspaceRole].canReassign ? () => setAssigningLead(selected) : undefined
            }
          />
        ) : (
          <WorkspaceEmpty label="Select a Lead from the List" />
        )}
      </section>

      {/* ================================================================= */}
      {/* Overlays                                                          */}
      {/* ================================================================= */}
      {personalOpen && (
        <PersonalLeadModal
          getIdToken={getIdToken}
          onClose={() => setPersonalOpen(false)}
          onAdded={(message, leadId) => {
            setPersonalOpen(false);
            setBanner({ tone: "success", text: message });
            // Opens as soon as the live list carries it.
            setSelectedId(leadId);
            markOpened(leadId);
          }}
        />
      )}

      {assigningLead && CAPABILITIES[workspaceRole].canReassign && (
        <AssignModal
          lead={assigningLead}
          employees={employees}
          managers={canAssignSideways ? subAdmins : []}
          onClose={() => setAssigningLead(null)}
          getIdToken={getIdToken}
          runAction={async (fn, success) => {
            try {
              const res = await fn();
              if (res.ok) setBanner({ tone: "success", text: success });
              else setBanner({ tone: "error", text: res.error || "Failed." });
              return res.ok;
            } catch {
              setBanner({ tone: "error", text: "Network error." });
              return false;
            }
          }}
        />
      )}
    </div>
  );
}
