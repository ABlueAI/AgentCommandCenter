# Small Business skills: a record for Mako 1.2

What this is: a list of everything Anthropic's **Small Business** plugin offers (its 44 skills and its
35 connector entries), kept in the repo so the Mako 1.2 builders have it when 1.2 starts. It
describes the plugin only. It is not a decision about which skills Mako uses; "Blue's picks" below
holds that once Blue gives it.

- **Source:** Anthropic's public repository
  [anthropics/knowledge-work-plugins](https://github.com/anthropics/knowledge-work-plugins), folder
  `small-business`, pinned at commit
  [`8c4d399`](https://github.com/anthropics/knowledge-work-plugins/tree/8c4d3998a134409430a7596fff7167de6260ed16/small-business)
  (committed 2026-12-17), plugin version 1.35.4 (its `.claude-plugin/plugin.json`).
- **Licence and credit:** the skills, their descriptions and the connector list are Anthropic's work,
  under the Apache License 2.0 (the repository's `LICENSE`). This page quotes short parts of the
  skill descriptions; the one-line summaries are ours.
- **Date:** 2026-12-17.
- **How the facts were made:** a script read every `skills/*/SKILL.md` front matter and the plugin's
  `.mcp.json` at the pinned commit and wrote the table's last two columns, the counts, the
  connector list and the size measure (the script is in the appendix). Only the grouping and the
  "What it does" lines were written by hand.

**Why it is here.** Blue, in the main chat, 2026-12-17:

> "we need to add the small business skills back. that helps the most with ensuring we get the right outcomes"

> "i wanted to use more of the small business skills. can you read me a list of the ones that were in the small business skills and i will tell youv which are most attractive to me. can we please at least store the knowledge of it into a file somewhere so it isnt lost forever when we start to build 1.2. i will need it then."

## The 44 skills

How to read the columns:

- **Apps its description names:** every name from the script's fixed list of product and service
  names that the skill's own description uses, so a name off that list (such as ChatGPT in
  `seo-ai-visibility`) is not shown. A name can come from an example phrase (for
  example `Google` in `seo-ai-visibility` comes from "nobody finds us on Google"). Some of these
  (Salesforce, NetSuite, M365, Yelp, Instagram and others) are not among the plugin's 35 connector
  entries; how a skill reaches them (another connector, or an export) is not verified here.
- **Works from files or pasted text alone?** "yes" with the clause that says so, quoted from the
  skill's description, or from its `compatibility` line when the description has no such clause.
  The script reads `compatibility` for the two skills that have one (`cash-flow-snapshot` and
  `ticket-deflector`), but only `ticket-deflector`'s quote comes from it; `cash-flow-snapshot`'s
  comes from its description. "needs ledger; else" where the description says it requires an accounting ledger but also
  names an upload route; "not stated" where the script's list of phrases (in the appendix) found no
  such clause, so a route worded some other way would also show "not stated". "yes" means the
  description names a file or pasted-text route, not that every feature works without a connector.
  The plugin's README says more broadly that "Every skill still works — from a CSV export, a pasted
  email, an uploaded PDF, or plain conversation"; the column reports only each skill's own
  description.

### Getting started and helpers (5)

| Skill | What it does (our words) | Apps its description names | Works from files or pasted text alone? |
|---|---|---|---|
| `smb-onboard` | Guided first setup: connects two tools, runs one real task, learns about the business and sets a weekly check-in. | none named | not stated |
| `smb-router` | The front door: hears a vague ask and sends it to the right skill, or explains what is on offer. | none named | not stated |
| `brand-style` | Captures the business's brand look and preferred output format, which every other skill then follows. | Canva, Notion | yes: "Captures the brand from a pasted website link or a plain-words description — never a hex code, co..." |
| `build-agent` | Turns a task the owner repeats by hand into a named skill they can call or schedule. | none named | not stated |
| `build-connector` | Connects a tool that has no official connector, through Zapier, with approval on anything that writes. | Zapier | not stated |

### Briefings and reports (6)

| Skill | What it does (our words) | Apps its description names | Works from files or pasted text alone? |
|---|---|---|---|
| `business-pulse` | One-page snapshot of cash, sales, pipeline, the week's commitments and the one thing that matters today. | Gmail, Calendar, HubSpot, QuickBooks, MYOB, NetSuite, M365, PayPal, Slack, Square, Stripe, Xero, Zoho Books | not stated |
| `monday-brief` | Monday morning briefing: the business snapshot plus saved reports plus the week ahead, in one page. | DocuSign, Expensify, Gmail, Calendar, HubSpot, QuickBooks, MYOB, NetSuite, M365, PayPal, Ramp, RingEx Chat, Shopify, Slack, Stripe, TikTok, Xero, Zoho Books | yes: "Requires no connectors and degrades gracefully, building from whatever of the ledger (MYOB, NetSu..." |
| `growth-pulse` | Checks whether sales and marketing are working and names three growth actions for the week. | none named | not stated |
| `marketing-monday` | Weekly growth briefing: growth check, what customers say, what competitors changed. | none named | not stated |
| `report-builder` | Turns a plain-words report request into a saved, repeatable report with a spreadsheet. | none named | yes: "Works fully from an uploaded CSV or XLSX when no connector is available" |
| `report-pack` | Runs a saved report on a schedule, wrapped in the business snapshot. | none named | yes: "or entirely from an uploaded CSV or XLSX" |

### Money and books (8)

| Skill | What it does (our words) | Apps its description names | Works from files or pasted text alone? |
|---|---|---|---|
| `cash-flow-snapshot` | 30, 60 and 90-day cash forecast with risk flags and a spreadsheet. | QuickBooks, MYOB, NetSuite, PayPal, Square, Stripe, Xero, Zoho Books | yes: "or a CSV upload — and produces a 30/60/90-day cash flow forecast with percentage-variance confide..." |
| `invoice-chase` | Drafts reminders for overdue invoices, gentler or firmer by each customer's payment history. | Airwallex, QuickBooks, MYOB, NetSuite, PayPal, Stripe, Xero, Zoho Books | not stated |
| `ap-processor` | Reads and codes incoming bills, matches them to orders and stages entries and a payment run for approval. | QuickBooks, NetSuite, Xero | yes: "reads bills and vendor statements out of the AP inbox or from uploaded PDFs and phone photos, pul..." |
| `pay-the-bills` | Bills from inbox to a staged payment run, with a cash check between coding and paying. | Expensify, Gmail, QuickBooks, MYOB, NetSuite, M365, Ramp, Xero, Zoho Books | yes: "and works from uploaded PDFs or phone photos with the run sheet exported for manual entry" |
| `month-end-prep` | Reconciles the books against payment processors, flags problems and writes a profit-and-loss summary. | QuickBooks, MYOB, NetSuite, PayPal, Shopify, Square, Stripe, Xero, Zoho Books | not stated |
| `close-month` | Month-end chain: reconcile, refresh the cash forecast, then send the close packet. | Gusto, QuickBooks, MYOB, NetSuite, PayPal, Ramp, Shopify, Square, Stripe, Xero, Zoho Books | needs ledger; else: "falling back to statement or CSV uploads" |
| `tax-prep` | Tax chain: confirms the books are closed, then prepares quarterly estimates or 1099 lists for the accountant. | Gusto, QuickBooks, MYOB, NetSuite, PayPal, Stripe, Xero, Zoho Books | needs ledger; else: "else CSV upload" |
| `tax-season-organizer` | Quarterly estimated tax figures or a year-end 1099 contractor list, as prep for an accountant (US). | QuickBooks, MYOB, NetSuite, PayPal, Stripe, Xero, Zoho Books | not stated |

### Payroll and hiring (4)

| Skill | What it does (our words) | Apps its description names | Works from files or pasted text alone? |
|---|---|---|---|
| `payroll-prep` | Gathers timesheets, flags anomalies and stages payroll for line-by-line approval. | Gusto, QuickBooks | yes: "or an uploaded spreadsheet, totals regular, overtime, and PTO hours by person, flags every anomal..." |
| `plan-payroll` | Payroll chain: cash forecast, chase overdue invoices to close a gap, then payroll prep. | Gmail, Gusto, QuickBooks, MYOB, NetSuite, M365, PayPal, Square, Stripe, Xero, Zoho Books | yes: "and falls back to CSV and timesheet uploads" |
| `job-post-builder` | Hiring packet from a brief: job post, interview guide with scoring, offer letter template. | DocuSign | not stated |
| `hiring-screener` | Ranks applicants against the job's rubric, drafts replies, books interviews and plans onboarding. | DocuSign, Gmail, Google Calendar, Drive, Gusto, M365 | yes: "and works entirely from uploaded resumes with drafted replies the owner sends by hand" |

### Sales and leads (9)

| Skill | What it does (our words) | Apps its description names | Works from files or pasted text alone? |
|---|---|---|---|
| `lead-finder` | Builds a scored list of look-alike prospects from the owner's best customers. | Apollo | yes: "Runs on Apollo when connected and falls back to web research plus an uploaded customer list when..." |
| `lead-triage` | Scores inbound CRM leads and ranks who to call today, with talking points. | HubSpot | not stated |
| `call-list` | Today's call list: the top leads, talking points, calendar time blocked, follow-ups drafted. | none named | not stated |
| `outreach-composer` | Writes outreach and follow-up sequences in the owner's own voice, each send approved. | none named | yes: "Runs draft-only when no mail connector is available, so the copy can be pasted anywhere" |
| `grow-pipeline` | Pipeline chain: market read, prospect list, outreach, CRM logging, with approval at each step. | none named | not stated |
| `crm-autopilot` | Keeps the CRM up to date from email, calendar and call notes, and cleans duplicates. | HubSpot, Salesforce | yes: "and builds a lightweight CRM in a spreadsheet for owners who don't have one" |
| `speed-to-lead` | Watches for new inquiries, qualifies them and drafts fast replies for approval. | none named | yes: "and works from forwarded or pasted inquiries when no connector is available" |
| `proposal-builder` | Turns call notes, photos or an RFP into a priced proposal or quote on the owner's templates. | none named | yes: "Works entirely from uploaded files when no connector is available, producing DOCX and PDF the own..." |
| `grant-rfp-writer` | Finds grants and bids the organisation qualifies for, decides go or no-go, drafts and tracks deadlines. | DocuSign, Calendar, Google Drive, M365, SAM.gov, DIBBS | yes: "and works from uploaded past submissions plus web research when nothing is connected" |

### Marketing and content (5)

| Skill | What it does (our words) | Apps its description names | Works from files or pasted text alone? |
|---|---|---|---|
| `content-strategy` | Reads sales data to pick what to promote, and writes a 30-day content brief. | QuickBooks, PayPal | not stated |
| `social-content-engine` | Runs an ongoing social posting calendar: graphics, captions in the owner's voice, staged for approval. | Canva, Shopify, Instagram | yes: "with no connectors, drafts the calendar and asset briefs for manual posting" |
| `canva-creator` | Turns an approved campaign brief into a full campaign: calendar, designs, copy, staged posts. | Canva, HubSpot, Facebook, Instagram, LinkedIn, X | not stated |
| `ad-manager` | Reads ad results, says what works and what wastes money, drafts new ads, applies approved changes. | Canva, TikTok, Zapier, Facebook | yes: "Works from exported CSV reports when nothing is connected, the normal starting point" |
| `seo-ai-visibility` | Audits and fixes how the business is found in search engines and in AI answers. | Google | yes: "Works on any public website with no connector" |

### Customers and inbox (4)

| Skill | What it does (our words) | Apps its description names | Works from files or pasted text alone? |
|---|---|---|---|
| `inbox-manager` | Sorts the inbox into needs-you, drafted and handled, and writes replies in the owner's voice. | none named | yes: "Works from pasted or forwarded email text when no mailbox is connected" |
| `ticket-deflector` | Answers a customer email or ticket with order and refund details; refunds only with approval. | PayPal, Shopify, Square, Stripe, Zoho Desk | yes: "Works from pasted or forwarded text alone. Atlassian, HubSpot, Mail, PayPal, Shopify, Square, Str..." |
| `review-reputation` | Gathers reviews and complaints into themes, drafts review replies and spots customers drifting away. | Shopify, Google, Yelp, Facebook | yes: "Works from pasted or exported reviews when nothing is connected" |
| `reactivate` | Finds customers who have stopped buying and drafts win-back messages. | none named | not stated |

### Stock and operations (2)

| Skill | What it does (our words) | Apps its description names | Works from files or pasted text alone? |
|---|---|---|---|
| `inventory-planner` | Works out what to reorder and when from sales speed, drafts orders, flags dead stock. | NetSuite, Shopify, Square | yes: "or an uploaded CSV, computes 7-day and 28-day sales velocity per item, projects a conservative st..." |
| `restock` | Reorder chain: sizes the order, drafts the purchase order and vendor email, stages the books entry. | Gmail, Calendar, QuickBooks, NetSuite, M365, Shopify, Square | yes: "or an uploaded sales and stock CSV, and deepens with QuickBooks, Gmail or M365, Calendar, and Net..." |

### Legal (1)

| Skill | What it does (our words) | Apps its description names | Works from files or pasted text alone? |
|---|---|---|---|
| `contract-review` | Plain-English review of NDAs and vendor contracts, with flagged terms and a marked-up copy. | DocuSign, Gmail, Google Drive, M365 | yes: "Reads contracts from local files, mail attachments (Gmail or M365), a connected file store (Googl..." |


## The 35 connector entries

From the plugin's `.mcp.json`, by the names it gives them:

`airwallex` · `apollo-io` · `atlassian` · `canva` · `clay` · `docusign` · `emergent` · `expensify` · `gmail` · `google-calendar` · `google-drive` · `gusto` · `hubspot` · `intuit-mailchimp` · `intuit-quickbooks` · `monday-com` · `myob` · `notion` · `paypal` · `ramp` · `ringex-chat` · `shopify` · `slack` · `square` · `stripe` · `tiktok` · `trello` · `wix` · `xero` · `zapier` · `zoho-books` · `zoho-crm` · `zoho-desk` · `zoho-projects` · `zoom`


Every entry is a hosted connector, a remote MCP server given by URL (verified: each of the 35
entries in `.mcp.json` has a `url`). The plugin's README calls them its "Connectors tab".

## For 1.2

- **Per-project connectors fit this.** Per-project connector switching is proposed as the first
  item of the 1.2 queue in PR #699 (still open when this was written). With it, a business pane could load only
  the skills Blue picks, with only the connectors that project needs, instead of all 35.
- **Skills without the plugin's connectors.** A skill can be installed on its own, as the user's own
  skill, without installing the plugin and its connector list, because the Apache-2.0 licence allows
  copying and changing the files as long as the licence and credit go with them. Builder's reading,
  not verified: it is drawn from the licence text and from skills being plain `SKILL.md` folders;
  check by copying one skill folder into a test project and confirming it loads, and that the
  skills which call another skill (the chains, such as `close-month` or `plan-payroll`) still find
  the skills they need. The skills also read files in the plugin's `shared` folder (verified: 146
  references to `shared/` across the pinned `SKILL.md` files), so a copy needs that folder too.
- **TikTok.** The `tiktok` connector (TikTok's ads API) belongs to TikTok, whose parent company,
  ByteDance, is based in China (builder's reading; who controls TikTok's ads API after the 2026 US
  joint venture is not verified). The China-origin rule (AGENTS.md "Engineering rules") is about AI
  models and hosted AI; builder's reading: this connector is an ads API, so the rule doesn't name
  it (not verified: whether anything behind TikTok's hosted MCP server calls a model). Flag it for
  Blue at the pin-and-scan step anyway, before it is turned on. Several skills use it: the
  descriptions of `ad-manager` and `monday-brief` name it, and `business-pulse`, `growth-pulse` and
  `marketing-monday` also read it when it is connected (verified: those five `SKILL.md` files, and
  the `smb-router` connector map, mention TikTok at the pinned commit). So leaving out `ad-manager`
  doesn't keep TikTok out; the gate is whether the `tiktok` connector is turned on.
- **Context cost.** Every installed skill's description loads into every session so Claude knows
  when to use it. Measured by the script at the pinned commit: the 44 descriptions are
  34,090 characters (34,682 with the skill names), about 8,500 tokens (8,700 with
  names) by the usual rule of about 4 characters a token (an estimate, not a tokenizer count). The
  whole front matter blocks, YAML layout included, are 36,738 characters. Loading only the picked
  skills, per project, cuts this in proportion.

## Blue's picks

Pending. Blue will say which skills are most attractive to him; they are recorded here, word for
word with the date, when he does (in this PR if they arrive before its first review, otherwise in a
follow-up PR).

## Appendix: the script

Python 3 with PyYAML, run as `python3 -I gen.py <checkout>/small-business` against a checkout of the
pinned commit. It reads `groups.json` from its own folder: a list of groups, each a list of
`[skill name, our one-line summary]` pairs (the first two columns of the tables above), and stops
if that list doesn't name exactly the plugin's skills.

```python
# Builds the skills table and connector list for docs/research/SMALL-BUSINESS-SKILLS.md
# from the plugin's own files. Usage: python3 -I gen.py <path-to>/small-business
import sys, os, re, json
import yaml  # PyYAML
root = sys.argv[1]
mcp = json.load(open(os.path.join(root, '.mcp.json'), encoding='utf-8'))['mcpServers']
plugin = json.load(open(os.path.join(root, '.claude-plugin', 'plugin.json'), encoding='utf-8'))
# Product names as the descriptions write them.
APPS = ['Airwallex','Apollo','Canva','DocuSign','Expensify','Gmail','Google Calendar','Calendar','Google Drive','Drive',
 'Gusto','HubSpot','Salesforce','QuickBooks','MYOB','NetSuite','M365','PayPal','Ramp','RingEx Chat','Shopify','Slack',
 'Square','Stripe','TikTok','Xero','Zapier','Zoho Books','Zoho Desk','Notion','Google','Yelp','Facebook','Instagram',
 'LinkedIn','X','SAM.gov','DIBBS']
FALLBACK = re.compile(r"(when (nothing|no [\w ]+?) is (connected|available|live)|when none are|no connectors?\b|"
 r"falls? back to|falling back to|works (entirely|fully) from|entirely from|or (an )?uploaded|or a CSV upload|else CSV upload|"
 r"from uploaded|local files|pasted or forwarded|forwarded or pasted|in a spreadsheet for owners who don't have one|draft-only|from a pasted)", re.I)
REQUIRES = re.compile(r"\bRequires (a \w+)", re.I)

def front(d):
    t = open(os.path.join(root, 'skills', d, 'SKILL.md'), encoding='utf-8').read()
    m = re.match(r'^---\n(.*?)\n---\n', t, re.S)
    if not m: sys.exit('no front matter in ' + d)
    fm = m.group(1)
    meta = yaml.safe_load(fm)
    if not isinstance(meta, dict) or not meta.get('name') or not meta.get('description'):
        sys.exit('name or description missing in ' + d)
    desc = ' '.join(str(meta['description']).split())
    compat = ' '.join(str(meta.get('compatibility') or '').split())
    return str(meta['name']).strip(), desc, compat, len(fm)

skills = {}
for d in sorted(os.listdir(os.path.join(root, 'skills'))):
    name, desc, compat, fmlen = front(d)
    if name != d: sys.exit('name %s differs from folder %s' % (name, d))
    found = [a for a in APPS if re.search(r'(?<![\w.])' + re.escape(a) + r'(?![\w])', desc)]
    # drop a generic name when the specific one is there
    if 'Google Calendar' in found and 'Calendar' in found: found.remove('Calendar')
    if 'Google Drive' in found and 'Drive' in found: found.remove('Drive')
    if any(a.startswith('Google ') for a in found) and 'Google' in found: found.remove('Google')
    # the optional `compatibility` key is read too, after the description
    sentences = re.split(r'(?<=[.;])\s+', desc) + ([compat] if compat else [])
    ev = None
    for sent in sentences:
        m = FALLBACK.search(sent)
        if m:
            # start the quote at the clause that holds the match
            cut = max(sent.rfind(c, 0, m.start()) for c in (', ', ': ', ' — ', '; '))
            ev = sent[cut + 2:] if cut >= 0 else sent
            ev = ev.strip(' —')
            break
    req = REQUIRES.search(desc)
    if ev:
        ev = ev.rstrip('.;')
        if len(ev) > 100: ev = ev[:97].rstrip() + '...'
        col = ('needs %s; else: "%s"' % (req.group(1).split()[-1], ev)) if req and 'no connector' not in ev.lower() else 'yes: "%s"' % ev
    else:
        col = 'not stated'
    skills[name] = dict(apps=found, files=col, chars=len(desc), namechars=len(name), fm=fmlen)

GROUPS = json.load(open(os.path.join(os.path.dirname(os.path.abspath(__file__)), 'groups.json'), encoding='utf-8'))
listed = [s for g in GROUPS for s, _ in g['skills']]
if sorted(listed) != sorted(skills): sys.exit('groups.json does not list exactly the plugin skills: %s' % sorted(set(listed) ^ set(skills)))
out = []
for g in GROUPS:
    out.append('\n### %s (%d)\n' % (g['group'], len(g['skills'])))
    out.append('| Skill | What it does (our words) | Apps its description names | Works from files or pasted text alone? |')
    out.append('|---|---|---|---|')
    for s, line in g['skills']:
        k = skills[s]
        out.append('| `%s` | %s | %s | %s |' % (s, line, ', '.join(k['apps']) or 'none named', k['files'].replace('|', '/')))
d = sum(k['chars'] for k in skills.values()); n = sum(k['namechars'] for k in skills.values()); f = sum(k['fm'] for k in skills.values())
out.append('\nMEASURE plugin=%s version=%s skills=%d connectors=%d desc_chars=%d name_plus_desc=%d front_matter=%d'
           % (plugin['name'], plugin['version'], len(skills), len(mcp), d, n + d, f))
out.append('CONNECTORS ' + ' · '.join('`%s`' % k for k in sorted(mcp)))
print('\n'.join(out))
```
