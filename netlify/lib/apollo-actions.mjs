// Allowlisted Apollo operations. The browser can only trigger these — it can
// never send an arbitrary path to Apollo with ADB's key attached.
// Reference: https://docs.apollo.io/reference/apollo-api

export const APOLLO_BASE = "https://api.apollo.io/api/v1";

/** Build a query string; array values become `key[]=a&key[]=b` as Apollo expects. */
export function toQuery(params = {}) {
  const qs = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === null || value === "") continue;
    if (Array.isArray(value)) {
      const k = key.endsWith("[]") ? key : `${key}[]`;
      for (const v of value) if (v !== "" && v != null) qs.append(k, String(v));
    } else {
      qs.append(key, String(value));
    }
  }
  const s = qs.toString();
  return s ? `?${s}` : "";
}

const clampPerPage = (n, max = 100) => Math.min(Math.max(parseInt(n, 10) || 25, 1), max);
const page = (n) => Math.max(parseInt(n, 10) || 1, 1);
// Blank values become undefined so they are never sent: with run_dedupe, Apollo
// treats an empty value as "clear this field" on the matched contact.
const str = (v, max = 500) => (typeof v === "string" && v.trim() ? v.trim().slice(0, max) : undefined);
const strArr = (v, max = 25) => {
  if (!Array.isArray(v)) return undefined;
  const out = v.filter((x) => typeof x === "string" && x.trim()).slice(0, max).map((x) => x.trim());
  return out.length ? out : undefined;
};
const id = (v) => {
  if (typeof v !== "string" || !/^[A-Za-z0-9_-]{6,64}$/.test(v)) throw new Error("Invalid id");
  return v;
};

/**
 * Each action returns { method, path, body? } — or throws on bad input.
 * `credits` documents Apollo credit cost so the UI can warn before spending.
 */
export const ACTIONS = {
  // 0 credits. Confirms the key works and returns the user that API-key requests act as.
  profile: { credits: 0, build: () => ({ method: "GET", path: "/users/api_profile" }) },

  // 0 credits. Net-new people; no emails/phones, last names obfuscated.
  searchPeople: {
    credits: 0,
    build: (p) => ({
      method: "POST",
      path:
        "/mixed_people/api_search" +
        toQuery({
          "person_titles[]": strArr(p.titles),
          include_similar_titles: p.includeSimilarTitles === false ? "false" : undefined,
          "person_seniorities[]": strArr(p.seniorities),
          "organization_locations[]": strArr(p.locations),
          "organization_industries[]": strArr(p.industries),
          "organization_num_employees_ranges[]": strArr(p.employeeRanges),
          q_keywords: str(p.keywords, 200),
          page: page(p.page),
          per_page: clampPerPage(p.perPage),
        }),
    }),
  },

  // 1 credit per page.
  searchOrganizations: {
    credits: 1,
    build: (p) => ({
      method: "POST",
      path:
        "/mixed_companies/search" +
        toQuery({
          "organization_locations[]": strArr(p.locations),
          "q_organization_keyword_tags[]": strArr(p.keywordTags),
          "organization_num_employees_ranges[]": strArr(p.employeeRanges),
          q_organization_name: str(p.name, 200),
          page: page(p.page),
          per_page: clampPerPage(p.perPage),
        }),
    }),
  },

  // 1+ credits when data is found. Phone reveal is NOT requested (8 credits + async webhook).
  enrichPerson: {
    credits: 1,
    build: (p) => ({
      method: "POST",
      path: "/people/match" + toQuery({ id: id(p.id), reveal_personal_emails: "false" }),
    }),
  },

  // 0 credits. run_dedupe avoids creating duplicates of contacts already saved.
  createContact: {
    credits: 0,
    build: (p) => ({
      method: "POST",
      path: "/contacts",
      body: {
        first_name: str(p.first_name, 100),
        last_name: str(p.last_name, 100),
        title: str(p.title, 200),
        organization_name: str(p.organization_name, 200),
        email: str(p.email, 200),
        website_url: str(p.website_url, 300),
        direct_phone: str(p.direct_phone, 50),
        corporate_phone: str(p.corporate_phone, 50),
        present_raw_address: str(p.present_raw_address, 300),
        label_names: strArr(p.label_names, 10),
        run_dedupe: true,
      },
    }),
  },

  // 0 credits. Searches ADB's own saved contacts.
  searchContacts: {
    credits: 0,
    build: (p) => ({
      method: "POST",
      path: "/contacts/search",
      body: {
        q_keywords: str(p.keywords, 200),
        sort_by_field: "contact_created_at",
        sort_ascending: false,
        page: page(p.page),
        per_page: clampPerPage(p.perPage),
      },
    }),
  },

  listDealStages: { credits: 0, build: () => ({ method: "GET", path: "/opportunity_stages" }) },

  listDeals: {
    credits: 0,
    build: (p) => ({
      method: "GET",
      path: "/opportunities/search" + toQuery({ sort_by_field: "amount", page: page(p.page), per_page: clampPerPage(p.perPage) }),
    }),
  },

  createDeal: {
    credits: 0,
    build: (p) => {
      const name = str(p.name, 200);
      if (!name) throw new Error("Deal name is required");
      // Number(null) and Number("") are 0; treat a missing amount as missing, not $0.
      const amount = p.amount === "" || p.amount == null ? NaN : Number(p.amount);
      return {
        method: "POST",
        path: "/opportunities",
        body: {
          name,
          // Apollo wants a plain numeric string, no commas or currency symbols.
          amount: Number.isFinite(amount) && amount >= 0 ? amount.toFixed(2) : undefined,
          account_id: p.account_id ? id(p.account_id) : undefined,
          opportunity_stage_id: p.opportunity_stage_id ? id(p.opportunity_stage_id) : undefined,
          closed_date: /^\d{4}-\d{2}-\d{2}$/.test(p.closed_date || "") ? p.closed_date : undefined,
        },
      };
    },
  },

  listSequences: {
    credits: 0,
    build: (p) => ({
      method: "POST",
      path: "/emailer_campaigns/search" + toQuery({ q_name: str(p.name, 100), page: 1, per_page: 100 }),
    }),
  },

  listEmailAccounts: { credits: 0, build: () => ({ method: "GET", path: "/email_accounts" }) },

  addToSequence: {
    credits: 0,
    build: (p) => {
      const seq = id(p.sequence_id);
      const contacts = (Array.isArray(p.contact_ids) ? p.contact_ids : []).slice(0, 100).map(id);
      if (!contacts.length) throw new Error("No contacts selected");
      return {
        method: "POST",
        path:
          `/emailer_campaigns/${seq}/add_contact_ids` +
          toQuery({
            emailer_campaign_id: seq,
            "contact_ids[]": contacts,
            send_email_from_email_account_id: id(p.email_account_id),
          }),
      };
    },
  },

  createTask: {
    credits: 0,
    build: (p) => {
      const types = ["call", "outreach_manual_email", "linkedin_step_connect", "linkedin_step_message", "action_item"];
      const type = types.includes(p.type) ? p.type : "call";
      // new Date(null) is 1970-01-01, so require a non-empty string first.
      const due = typeof p.due_at === "string" && p.due_at ? new Date(p.due_at) : new Date(NaN);
      if (Number.isNaN(due.getTime())) throw new Error("Invalid due date");
      return {
        method: "POST",
        path: "/tasks",
        body: {
          user_id: id(p.user_id),
          contact_id: id(p.contact_id),
          type,
          priority: ["high", "medium", "low"].includes(p.priority) ? p.priority : "medium",
          status: "scheduled",
          due_at: due.toISOString(),
          title: str(p.title, 200),
          note: str(p.note, 2000),
        },
      };
    },
  },

  // Usually needs a master key; the UI treats a 403 here as "not available".
  usageStats: { credits: 0, build: () => ({ method: "POST", path: "/usage_stats/api_usage_stats" }) },
};
