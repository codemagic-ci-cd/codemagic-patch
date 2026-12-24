import { listOAuthProviders, OAUTH_PROVIDERS, type OAuthProvider } from "./selfhostInstall";
import {
  CLOUDFLARE_ENABLE_LATER_URL,
  CLOUDFLARE_VERIFY_DOCS_URL,
  PRODUCT_NAME,
} from "./branding";
import { PLAIN_PALETTE, type Palette } from "./output";
import { ORIGIN_VERIFY_HEADER } from "./providers/cloudfront";
import {
  DEFAULT_POLL_INTERVAL_MILLISECONDS,
  DEFAULT_POLL_TIMEOUT_MILLISECONDS,
  type CnameDiagnosis,
  type DnsProvider,
  type RecordDiagnosis,
} from "./selfhostDns";
import { isIP } from "node:net";
import { publicIpv4OrNull } from "./selfhostRemote";

/** Outline external steps before the first install. Resumed runs have already shown them. */
export function renderBeforeYouStart(): string[] {
  return [
    "The install asks you to do a few things outside this terminal along the way, so have these ready:",
    "",
    "  1. A server to install onto",
    "     A fresh Linux VPS (Ubuntu or Debian is the usual choice) with at least 2 GB of RAM, and SSH access to it as root or a user with sudo.",
    "",
    "  2. Access to your domain's DNS",
    "     You will add two records at your DNS provider, and the install waits until they resolve.",
    "",
    `  3. A ${listOAuthProviders((provider) => OAUTH_PROVIDERS[provider].displayName)} account that can create an OAuth app`,
    `     Your chosen provider handles sign-in, so the install has you register the server there.`,
    "",
    "  4. Optional: a Cloudflare or AWS account for the CDN",
    "     Update files can be served through a CDN. Skipping this keeps the install complete; you can add it later.",
    "",
    "  5. Optional: a Postgres database you already run",
    "     For backups and point-in-time recovery, and for disk space above a few million daily active users. The install can keep the database on the server.",
    "",
    // Disclose telemetry before installation because reporting can start as soon as the
    // server is healthy.
    `The server sends Codemagic a daily anonymous usage report: aggregate counts only, nothing that identifies you, your apps, or your users. Turn it off with --no-telemetry, or later with SERVER_TELEMETRY=false in .env.selfhost on the server.`,
    "",
    "Nothing is installed until the DNS records are in place, so stopping at any question before then leaves nothing behind.",
  ];
}

export type DnsRecordRequest = {
  hostname: string;
  purpose: string;
  type: "A" | "CNAME";
  value: string;
};

/**
 * Some DNS consoles append the zone automatically. Show both names to avoid doubling the
 * suffix.
 */
export function renderDnsRecordBlock(
  record: DnsRecordRequest,
  index: number | null,
  zone: string | null,
  palette: Palette = PLAIN_PALETTE,
): string[] {
  const relative =
    zone !== null && record.hostname.endsWith(`.${zone}`)
      ? record.hostname.slice(0, -(zone.length + 1))
      : null;

  return [
    // Numbering a single record makes it look like another step in the walkthrough.
    index === null ? `  ${record.purpose}` : `  ${String(index)}. ${record.purpose}`,
    `       Type   ${palette.value(record.type)}`,
    relative === null
      ? `       Name   ${palette.value(record.hostname)}`
      : `       Name   ${palette.value(relative)}   (some consoles want the whole ${record.hostname})`,
    `       Value  ${palette.value(record.value)}`,
    // TTL units and automatic defaults vary by provider.
    "       TTL    the lowest value offered (often 60 or \"Auto\")",
  ];
}

export function renderDnsIntro(input: {
  provider: DnsProvider | null;
  nameservers: readonly string[];
}): string[] {
  const lines = [
    "Your server needs a name people's apps can reach it by, so the next step is adding records to your domain.",
    "",
  ];

  if (input.provider !== null) {
    lines.push(
      `Your domain's records are managed by ${input.provider.name}:`,
      `  ${input.provider.consoleUrl}`,
    );
  } else if (input.nameservers.length > 0) {
    lines.push(
      "Your domain's records are managed by whoever runs these nameservers:",
      ...input.nameservers.map((nameserver) => `  ${nameserver}`),
    );
  } else {
    lines.push("Add these where you manage your domain's DNS records:");
  }

  lines.push(
    "",
    `Each record is checked every ${String(DEFAULT_POLL_INTERVAL_MILLISECONDS / 1_000)} seconds, for up to ${String(DEFAULT_POLL_TIMEOUT_MILLISECONDS / 60_000)} minutes.`,
  );

  return lines;
}

/** NAT and IPv6-only hosts may expose no public IPv4 address to the survey. */
export function renderPublicAddressQuestion(input: {
  host: string;
  resolvedFromTarget: string | null;
  sshTarget: string;
}): string[] {
  return [
    `Could not work out ${input.sshTarget}'s public IP address from the server itself — it reports no public address of its own, which is usual behind NAT (Oracle Cloud, a VM behind a router) or on an IPv6-only host.`,
    "The DNS records need it, so enter it here. It is on your provider's console page for this server.",
    ...(input.resolvedFromTarget === null
      ? []
      : [
          `${input.host} resolves to ${input.resolvedFromTarget} from this machine; press Enter if that is the server's public address.`,
        ]),
  ];
}

export function describePublicAddressProblem(value: string): string | null {
  if (isIP(value) !== 4) {
    return "Enter the server's public IPv4 address, in the form 203.0.113.7.";
  }

  return publicIpv4OrNull(value) === null
    ? `${value} is a private address. The records need the address people reach the server at from the internet.`
    : null;
}

export function renderPublicAddressRequired(sshTarget: string): string {
  return `Could not work out ${sshTarget}'s public IP address, and the DNS records cannot be created or checked without it. Pass --public-ip <address> and run the command again.`;
}

export function renderDnsRecords(
  records: readonly DnsRecordRequest[],
  zone: string | null,
  palette: Palette = PLAIN_PALETTE,
): string[] {
  return records.flatMap((record, index) => [
    ...(index === 0 ? [] : [""]),
    ...renderDnsRecordBlock(record, index + 1, zone, palette),
  ]);
}

/**
 * Surface actionable DNS problems on first detection so users can fix them while polling
 * continues.
 */
export function renderRecordExplanation(
  hostname: string,
  expected: string,
  diagnosis: RecordDiagnosis,
): string[] | null {
  switch (diagnosis.kind) {
    case "match":
    case "missing":
      return null;
    case "different":
      return [
        `${hostname} resolves to ${diagnosis.found.join(", ")}, not to this server (${expected}).`,
        "If you just changed the record, it can take a few minutes. If it has been longer, check for an older record for the same name — replacing the value is not the same as adding a second record. This keeps checking meanwhile.",
      ];
    case "cloudflare-proxied":
      return [
        `${hostname} is going through Cloudflare's proxy (the orange cloud) rather than straight to this server.`,
        "Turn the proxy off for this record for now — click the orange cloud so it turns grey. The server needs a direct connection to get its HTTPS certificate; you can turn the proxy back on afterwards. This keeps checking meanwhile.",
      ];
  }
}

/**
 * A proxied record can point at the right server. Distinguish it from a missing or incorrect
 * record.
 */
export function renderRecordWaitTimeout(
  hostname: string,
  expected: string,
  diagnosis: RecordDiagnosis,
  /** The wait moved to the system resolver, whose cached "no record" can outlast the wait. */
  fellBack = false,
): string {
  switch (diagnosis.kind) {
    case "cloudflare-proxied":
      return `The record for ${hostname} exists and points at Cloudflare — turn the orange cloud next to it grey (DNS only), then run the same command again.`;
    case "different":
      return `${hostname} still points at ${diagnosis.found.join(", ")}, not at this server (${expected}). Replace the old record with the value above, then run the same command again.`;
    case "match":
    case "missing":
      return `${hostname} still does not resolve — the record was not added, or was added under a different name (some consoles double the domain when the Name field is given the whole hostname)${
        fellBack ? ", or your network's resolver is still caching the old answer" : ""
      }. ${fellBack ? "Check the record, wait a little, and" : "Add it, then"} run the same command again.`;
  }
}

export function renderDnsWaitStep(hostname: string): string {
  return `waiting for ${hostname} (Ctrl+C to set up later)`;
}

export function renderDnsWaitDetail(
  hostname: string,
  diagnosis: RecordDiagnosis,
): string {
  switch (diagnosis.kind) {
    case "match":
      return `${hostname} points at this server`;
    case "missing":
      return `waiting — ${hostname} does not resolve yet`;
    case "different":
      return `waiting — ${hostname} still points at ${diagnosis.found.join(", ")}`;
    case "cloudflare-proxied":
      return `waiting — ${hostname} still has the orange cloud on`;
  }
}

export function renderResolverFallbackWarning(): string {
  return "asking your network's resolver instead of the zone's nameservers — a new record can take a few minutes longer to show up here";
}

export function renderDnsAbandoned(
  records: readonly DnsRecordRequest[],
): string[] {
  return [
    "Stopping here. Nothing has been installed yet.",
    "",
    "Add the records above, then run the same command again:",
    ...records.map((record) => `  ${record.hostname} -> ${record.value}`),
  ];
}

export function renderOAuthIntro(input: {
  creationUrl: string;
}): string[] {
  return [
    `People use GitHub for ${PRODUCT_NAME} sign-in, so GitHub needs to know about your server.`,
    "",
    "The form comes pre-filled at:",
    `  ${input.creationUrl}`,
    "",
    // The organization form returns 404 for users without access.
    "This creates the app on your own GitHub account. If your team should own it instead, create it under the organization's Settings > Developer settings — everything below is the same.",
  ];
}

export function oauthAppUrl(provider: OAuthProvider, extra: Record<string, string> = {}): string {
  const { app, extraFields } = OAUTH_PROVIDERS[provider];
  return app.url({
    ...Object.fromEntries(extraFields.map((field) => [field.flag, field.default])),
    ...extra,
  });
}

export function renderOAuthRepairIntro(input: {
  provider: OAuthProvider;
  callbackUrl: string;
  settingsUrl: string;
}): string[] {
  const { app } = OAUTH_PROVIDERS[input.provider];
  return [
    app.repair.instructions,
    input.settingsUrl,
    app.repair.credentials,
    "Check that the existing app uses this callback value:",
    "",
    app.callbackField,
    input.callbackUrl,
  ];
}

/** Keep each value on its own line so wrapping cannot break a pasted URL. */
export function renderManualOAuthFormValues(input: {
  callbackUrl: string;
  provider: OAuthProvider;
}): string[] {
  return [
    "Copy the value below each field name into the form:",
    "",
    "Name",
    PRODUCT_NAME,
    "",
    OAUTH_PROVIDERS[input.provider].app.callbackField,
    input.callbackUrl,
  ];
}

export function renderManualOAuthVerifiedLater(provider: OAuthProvider): string[] {
  return [
    "These credentials will be checked when you first sign in to the dashboard.",
    `If sign-in rejects them, correct them with: cmpatch selfhost install --repair --oauth-provider ${provider}`,
  ];
}

export function renderOAuthFormValues(
  input: {
    apiDomain: string;
    callbackUrl: string;
    name: string;
  },
  palette: Palette = PLAIN_PALETTE,
): string[] {
  return [
    "If anything is blank, these are the three values:",
    `  Application name            ${palette.value(input.name)}`,
    `  Homepage URL                ${palette.value(`https://${input.apiDomain}/`)}`,
    // One entry is enough even when the form offers another row.
    `  Authorization callback URL  ${palette.value(input.callbackUrl)}`,
    "",
    'Press "Register application", then "Generate a new client secret".',
    "GitHub shows the secret once and never again, so copy it before leaving the page.",
  ];
}

export function renderOAuthShapeProblem(problem: string): string {
  switch (problem) {
    case "swapped":
      return "Those look swapped: the long string of letters and numbers is the client secret, and the shorter one is the client ID.";
    case "client-id-shape":
      return "That does not look like a client ID. It is the short value shown at the top of the app's page, next to \"Client ID\".";
    case "client-secret-shape":
      return "That does not look like a client secret. It is the long value shown once after you press \"Generate a new client secret\".";
    default:
      return "Both the client ID and the client secret are needed.";
  }
}

export function renderIncompleteIntro(input: {
  failure: string;
  serverUrl: string | null;
  startedAt: string | null;
}): string[] {
  const what: Record<string, string> = {
    cloudflare: "The Cloudflare token was not accepted.",
    cloudfront: "The CloudFront settings were not accepted.",
    docker: "Docker was not usable on the server.",
    domains: "One of the domains was not accepted.",
    oauth: "The OAuth sign-in settings were not accepted.",
    "public-https":
      "The server never became reachable over HTTPS — usually a domain pointing somewhere else, or ports 80 and 443 still closed.",
    unknown: "It stopped part-way through.",
  };

  return [
    `Setting up${input.serverUrl === null ? "" : ` ${input.serverUrl}`} was started here${
      input.startedAt === null ? "" : ` on ${formatDay(input.startedAt)}`
    } and did not finish.`,
    what[input.failure] ?? (what.unknown as string),
    "",
    "Nothing has been lost. What would you like to do?",
  ];
}

function formatDay(isoTimestamp: string): string {
  const parsed = Date.parse(isoTimestamp);
  return Number.isNaN(parsed)
    ? isoTimestamp
    : new Date(parsed).toISOString().slice(0, 10);
}

export function renderDatabaseChoice(): string[] {
  return [
    "Device metrics and accounts are stored in Postgres.",
    "You can install the database on this server. A separate one is for backups and point-in-time recovery, and it becomes necessary for storage above a few million users.",
    "This install cannot switch later.",
  ];
}

export function renderDatabaseConnection(): string[] {
  return [
    "Create a Postgres database in your provider's console, then paste the connection string.",
    "It looks like postgresql://user:password@host:25060/database?sslmode=require.",
    "If the string contains sslrootcert or verify-full, turn certificate verification off and copy it again.",
  ];
}

export function renderDatabaseAllow(ip: string): string[] {
  return [
    "Allow this server to connect, then I'll check from the server itself.",
    "",
    `  Allow ${ip}.`,
    "  DigitalOcean: Network Access, trusted sources.",
    "  AWS: the database security group. The database also has to be publicly reachable when this server is not on the same private network.",
    "  Google Cloud: authorized networks, for a database that has a public IP. The Cloud SQL proxy is a different setup, and this install cannot use it.",
    "",
    "  The database user needs to be allowed to create tables. The admin user your provider created is fine.",
  ];
}

export function renderCdnPurpose(): string[] {
  return [
    "Update files are downloaded by every device that takes an update, so putting a CDN in front of them makes updates faster and takes the load off your server.",
    "You can skip this and turn it on later; nothing about the install changes.",
  ];
}

/** Keep Cloudflare discoverable and explain why the current configuration cannot use it. */
export function renderCloudflareUnavailable(input: {
  nameserversRead: boolean;
  storageDomain: string;
  zone: string | null;
}): string[] {
  const { storageDomain, zone } = input;
  return [
    zone === null
      ? `Couldn't work out which zone holds ${storageDomain}, so this install can't tell whether Cloudflare serves it.`
      : input.nameserversRead
        ? `The nameservers for ${zone} don't look like Cloudflare's, so this install can't set Cloudflare up for you.`
        : `Couldn't read the nameservers for ${zone}, so this install can't tell whether Cloudflare serves it.`,
    "",
    "Nothing has been installed yet, so stopping here costs nothing. Once this run has stood a server up, though, the CDN it was given is the one it keeps — a later run against that server never asks this again. So either",
    zone === null
      ? `  stop now with Ctrl+C, check that ${storageDomain} resolves, and start the install again, or`
      : `  stop now with Ctrl+C, add ${zone} to Cloudflare, and start the install again once the nameserver change has taken effect, or`,
    "  if it is on Cloudflare already, start the install again with --cloudflare --cloudflare-api-token <token> --cloudflare-zone-id <id>, which skips this check, or",
    "  pick one of the other options — Cloudflare can be turned on by hand afterwards:",
    `  ${CLOUDFLARE_ENABLE_LATER_URL}`,
  ];
}

export function renderCloudflareTokenIntro(
  input: {
    storageDomain: string;
    templateUrl: string;
    zone: string | null;
  },
  palette: Palette = PLAIN_PALETTE,
): string[] {
  return [
    `${PRODUCT_NAME} needs permission to clear Cloudflare's cache when you publish a release — otherwise devices keep downloading the previous version until the cache expires on its own.`,
    "",
    "A token with exactly those permissions already ticked can be created at:",
    `  ${input.templateUrl}`,
    "",
    // Keep manual steps visible because the prefilled link may not work for every account.
    "If you would rather create it by hand: My Profile > API Tokens > Create Token > Create Custom Token, with",
    `  Permissions   ${palette.value("Zone > Cache Purge > Purge")}`,
    `  Permissions   ${palette.value("Zone > Zone > Read")}`,
    `  Zone Resources  ${palette.value(`Include > Specific zone > ${input.zone ?? input.storageDomain}`)}`,
    "",
    'Press "Continue to summary", then "Create Token".',
    "Cloudflare shows the token once and never again, so copy it before leaving the page.",
  ];
}

export function renderZoneLookupProblem(input: {
  kind: string;
  nameserversAreCloudflare: boolean;
  zone: string;
}): string[] {
  switch (input.kind) {
    case "not-on-this-account":
      return input.nameserversAreCloudflare
        ? [
            `${input.zone} is on Cloudflare, but not on the account this token belongs to.`,
            "Create the token while signed in to the account that holds this domain, or switch accounts in the top-left of the Cloudflare dashboard first.",
          ]
        : [
            `Could not find ${input.zone} on this Cloudflare account.`,
            "Check that the domain is added to Cloudflare and that you created the token on the same account.",
          ];
    case "no-zone-read":
      return [
        "This token cannot list zones, so the zone id cannot be looked up for you.",
        "Either create the token from the link above (it includes Zone > Read), or find the Zone ID on the domain's Overview page in Cloudflare and pass it with --cloudflare-zone-id.",
      ];
    default:
      return [
        "Could not reach Cloudflare to look up the zone id.",
        "Find the Zone ID on the domain's Overview page in Cloudflare and pass it with --cloudflare-zone-id.",
      ];
  }
}

/** Caddy needs a direct connection to obtain its certificate before proxying. */
export function renderProxySwitch(storageDomain: string): string[] {
  return [
    "Downloads are not going through Cloudflare yet. Two settings in the Cloudflare dashboard turn that on, and they are yours to do:",
    "",
    ...renderProxySwitchSteps(storageDomain),
    "",
    'Answer "Not yet" to skip this: the install stays complete, and the steps are repeated at the end so you can finish them later.',
  ];
}

export function renderProxySwitchSteps(storageDomain: string): string[] {
  return [
    `1. DNS > Records: find ${storageDomain} and click its grey cloud so it turns orange (Proxied). The install left it grey because the server had to get its certificate over a direct connection first.`,
    "",
    '2. SSL/TLS > Overview: make sure the mode is "Full (strict)". "Flexible" sends Cloudflare to your server over plain http, which loops forever against a server that only speaks https.',
  ];
}

export function renderCloudflareRemaining(
  storageDomain: string,
  leadIn: string,
  options: { cacheRule: boolean } = { cacheRule: true },
): string[] {
  return [
    leadIn,
    ...renderProxySwitchSteps(storageDomain),
    ...(options.cacheRule ? ["", ...renderCacheRule(storageDomain)] : []),
  ];
}

export function renderCacheRuleAdded(
  storageDomain: string,
  written: boolean,
): string {
  return written
    ? `Added a Cloudflare cache rule for ${storageDomain}: downloads are cached by the server's own cache headers.`
    : `${storageDomain} already has a matching Cloudflare cache rule, so it was left as it is.`;
}

/** "Full" works against the server's real certificate; strict also checks it. */
export function renderFullSslAdvice(zone: string): string {
  return `SSL/TLS for ${zone} is "Full", which works. "Full (strict)" also checks the server's certificate and is the safer choice: SSL/TLS > Overview in Cloudflare.`;
}

export function renderSslBlocksProxy(zone: string, mode: string): string[] {
  return [
    `SSL/TLS for ${zone} is "${renderSslMode(mode)}", so the proxy stays off for now.`,
    mode === "flexible"
      ? "With Flexible, Cloudflare asks your server over plain http, your server redirects to https, and downloads loop forever."
      : "With SSL/TLS off, Cloudflare cannot reach a server that only speaks https.",
    'Set SSL/TLS > Overview to "Full (strict)" in Cloudflare. It applies to the whole domain, so check that its other sites work with it too.',
  ];
}

export function renderSslBlockedLeadIn(zone: string, mode: string): string {
  return `Downloads are not going through Cloudflare yet, because SSL/TLS for ${zone} is "${renderSslMode(mode)}":`;
}

export function renderProxyUnconfirmedLeadIn(storageDomain: string): string {
  return `The Cloudflare proxy is on for ${storageDomain}, but downloads were not confirmed through it yet. If they still are not, check:`;
}

function renderSslMode(mode: string): string {
  return mode === "off" ? "Off" : mode === "flexible" ? "Flexible" : mode;
}

export function renderProxySwitchWaitStep(): string {
  return "waiting for the Cloudflare proxy (Ctrl+C: stop waiting)";
}

export function renderProxySwitchWaitDetail(
  hostname: string,
  diagnosis: RecordDiagnosis,
): string {
  switch (diagnosis.kind) {
    case "cloudflare-proxied":
      return `${hostname} now resolves into Cloudflare`;
    case "match":
      return `waiting — ${hostname} still bypasses Cloudflare`;
    case "different":
      return `waiting — ${hostname} still points at ${diagnosis.found.join(", ")}`;
    case "missing":
      return `waiting — ${hostname} is not answering right now`;
  }
}

export function renderProxiedCheckProblem(
  storageDomain: string,
  check: {
    kind: string;
    last?: RecordDiagnosis;
    location?: string;
    status?: number;
  },
): string[] {
  switch (check.kind) {
    case "redirect-loop":
      return [
        `${storageDomain} is redirecting to itself, over and over.`,
        'That is what "Flexible" SSL/TLS does here: Cloudflare asks your server over plain http, your server redirects to https, and Cloudflare asks over http again.',
        'Set SSL/TLS > Overview to "Full (strict)" in Cloudflare, then run this check again.',
      ];
    case "origin-unreachable":
      return [
        `Cloudflare could not reach your server (it answered with ${String(check.status ?? 0)}).`,
        `Check that ${storageDomain} still points at the server's address, and that ports 80 and 443 are open to Cloudflare.`,
      ];
    case "not-proxied-at-authority":
      return [
        check.last?.kind === "missing"
          ? `${storageDomain} did not answer the DNS check at all.`
          : check.last?.kind === "different"
            ? `${storageDomain} resolves to ${check.last.found.join(", ")}, which is not a Cloudflare address.`
            : `${storageDomain} still resolves to this server's own address, not into Cloudflare.`,
        `In Cloudflare's DNS > Records, check the cloud next to ${storageDomain}: it may still be grey, or the orange cloud may have been turned on for a different record.`,
      ];
    case "not-through-cloudflare":
      return [
        `${storageDomain} answered, but not through Cloudflare.`,
        // DNS already points to Cloudflare at this stage.
        "The DNS check just saw the record resolve into Cloudflare, so this machine is most likely still using the old, cached address. Give it a few minutes and run this check again.",
      ];
    default:
      return [
        `Could not confirm that ${storageDomain} is served through Cloudflare.`,
        "Downloads still work; they are just not going through the CDN yet.",
      ];
  }
}

/** A purge-only token cannot create cache rules. */
export function renderCacheRule(
  storageDomain: string,
  palette: Palette = PLAIN_PALETTE,
): string[] {
  return [
    "One more setting has to be added by hand in Cloudflare.",
    "",
    ...renderCacheRuleSteps(storageDomain, palette),
  ];
}

export function renderCacheRuleSteps(
  storageDomain: string,
  palette: Palette = PLAIN_PALETTE,
): string[] {
  return [
    "In Cloudflare, go to Caching > Cache Rules > Create rule:",
    `  Rule name              ${palette.value("Codemagic Patch manifests")}`,
    `  When incoming requests match   ${palette.value(`Hostname equals ${storageDomain}`)}`,
    `  Cache eligibility      ${palette.value("Eligible for cache")}`,
    `  Edge TTL               ${palette.value("Use cache-control header if present, bypass cache if not")}`,
    // Overriding edge TTL can leave clients on a stale manifest.
    "  Browser TTL            leave as it is",
    "",
    "Do not set an Edge TTL override — the server sends its own cache headers, and an override would keep old manifests alive past a purge.",
  ];
}

/** Verifying caching requires a published release. */
export function renderCacheRuleNextSteps(): string[] {
  return [
    "Downloads are cached at Cloudflare's edge from the first release on. To see it working once one is published:",
    `  ${CLOUDFLARE_VERIFY_DOCS_URL}`,
  ];
}

// Each checkmark records a user-confirmed console step. The CLI cannot verify AWS
// configuration directly.

export function renderCloudFrontIntro(input: {
  apiDomain: string;
  guideUrl: string;
  originDomain: string;
  storageDomain: string;
}): string[] {
  return [
    "CloudFront is set up in the AWS Console — this command cannot create AWS resources for you, and will not ask for AWS credentials that could.",
    "",
    "What it does: walks you through each screen, prints the exact values to paste, and checks the result afterwards.",
    "",
    "Three hostnames are involved, and two of them differ by one word, so here they are together:",
    `  ${input.apiDomain}   your dashboard and API — does not change`,
    `  ${input.storageDomain}   where devices download from — moves to CloudFront at the very end`,
    `  ${input.originDomain}   what CloudFront fetches from — stays on this server`,
    "",
    // Keep the existing download path live until the distribution is ready.
    `Do not point ${input.storageDomain} at CloudFront yet. It has to stay on this server for the whole install, or the server cannot get its HTTPS certificate. This command will tell you when to move it.`,
    "",
    `Full guide: ${input.guideUrl}`,
  ];
}

/**
 * Ask about an existing header before generating a value that could break a resumed setup.
 */
export function renderOriginSecretRerunAsk(): string[] {
  return [
    "CloudFront proves it is CloudFront by sending a secret header to your server, and both sides have to carry the same value.",
    "",
    "If a previous run of this command stopped after you had already created the distribution in AWS, that distribution is still sending the value from that run — answer yes below and this command will keep it instead of making a new one.",
    "",
    "Setting up CloudFront for the first time? Answer no.",
  ];
}

export function renderOriginSecretLookup(input: {
  headerName: string;
  originDomain: string;
}): string[] {
  return [
    `Open that distribution in the CloudFront console, choose Origins, select ${input.originDomain}, and choose Edit. Under "Add custom header" you will find ${input.headerName} and its value.`,
    "",
    "Paste that value below, exactly as the Console shows it.",
    "",
    "Cannot find it? Leave the answer empty and press Enter — a new value is made instead, and the step after this says where to paste it over the old one.",
    "",
    "The screens after this are the ones you have already been through. Where a step is done, confirm it and move on; where a value is asked for, read it off the distribution you made — except the access key's secret half, which AWS shows once and never again. Step ③ says what to do if that one was not saved.",
  ];
}

export function renderOriginSecretRegenerating(): string[] {
  return [
    "No value given, so a new one is below. The distribution you already created is still sending the old one, so its custom header has to be changed to match — step ② below is where that is done.",
  ];
}

export type OriginSecretSource =
  | "generated"
  | "existing"
  | "supplied";

export function renderOriginSecret(
  input: {
    headerName: string;
    secret: string;
    source?: OriginSecretSource;
  },
  palette: Palette = PLAIN_PALETTE,
): string[] {
  const source = input.source ?? "generated";
  return [
    source === "existing"
      ? "Keeping the header value your distribution already sends. Your server will be set up to accept exactly this:"
      : source === "supplied"
        ? "Using the header value you passed on the command line. Your server will be set up to accept exactly this:"
        : // The sentence explaining what the header is for has already been
          // said by the question that comes before this block; repeating it
          // here made the same paragraph appear twice, a few lines apart.
          "Here is the value, then — you will paste it into the distribution in a moment:",
    "",
    `  Header name   ${palette.value(input.headerName)}`,
    `  Header value  ${palette.value(input.secret)}`,
    "",
    source === "generated"
      ? // Shown once, like every other generated secret: it is written straight
        // into the server's settings and never printed again.
        "This is shown once. Copy it now."
      : "Compare it with the distribution once more before continuing: one wrong character and every download fails.",
  ];
}

export function renderAcmStep(
  input: {
    consoleUrl: string;
    provider: DnsProvider | null;
    storageDomain: string;
  },
  palette: Palette = PLAIN_PALETTE,
): string[] {
  return [
    "① A certificate for the download domain, in AWS Certificate Manager.",
    "",
    `  ${input.consoleUrl}`,
    "",
    // CloudFront only lists certificates issued in us-east-1.
    `  Region        ${palette.value("US East (N. Virginia) — us-east-1")}. CloudFront cannot use a certificate from any other region.`,
    `  Domain name   ${palette.value(input.storageDomain)}`,
    `  Validation    ${palette.value("DNS validation")}`,
    "",
    input.provider === null
      ? `AWS then shows a CNAME record, and it is yours to add: it goes in your domain's DNS, the same place the records above went. The certificate stays "Pending validation" until it is there — this command cannot add it for you.`
      : `AWS then shows a CNAME record, and it is yours to add: it goes in ${input.provider.name}, the same place the records above went. The certificate stays "Pending validation" until it is there — this command cannot add it for you.`,
    ...(input.provider === null ? [] : ["", `  ${input.provider.consoleUrl}`]),
    "",
    "Paste the record here when AWS shows it and this command will watch your DNS until it goes live, or press Enter to skip and add it on your own.",
  ];
}

export function renderAcmValidationRecord(
  input: {
    name: string;
    provider: DnsProvider | null;
    value: string;
    zone: string | null;
  },
  palette: Palette = PLAIN_PALETTE,
): { after: string[]; intro: string[]; record: string[] } {
  return {
    intro: [
      input.provider === null
        ? "Add this record where you manage your domain's DNS:"
        : `Add this record at ${input.provider.name}:`,
      ...(input.provider === null ? [] : [`  ${input.provider.consoleUrl}`]),
    ],
    record: renderDnsRecordBlock(
      {
        hostname: input.name,
        purpose: "Proves to AWS that the domain is yours",
        type: "CNAME",
        value: input.value,
      },
      null,
      input.zone,
      palette,
    ),
    after: [
      "AWS rechecks every few minutes, and the certificate turns Issued shortly after the record goes live.",
    ],
  };
}

export function renderAcmWaitStep(): string {
  return "waiting for the CNAME (Ctrl+C to add it later)";
}

export function renderAcmWaitDetail(
  name: string,
  diagnosis: CnameDiagnosis,
): string {
  switch (diagnosis.kind) {
    case "match":
      return `${name} is live`;
    case "missing":
      return "waiting — the CNAME does not resolve yet";
    case "doubled":
      // A DNS console that appends the zone can silently duplicate the suffix supplied by
      // ACM.
      return `the CNAME name ended up doubled — found it at ${diagnosis.at}`;
    case "different":
      return `waiting — the CNAME points at ${diagnosis.found.join(", ")}`;
  }
}

/** DNS validation can finish after the wait expires. */
export function renderAcmWaitGaveUp(
  input: { expected: string; name: string; zone: string | null },
  diagnosis: CnameDiagnosis,
): string[] {
  switch (diagnosis.kind) {
    case "match":
      return [];
    case "doubled":
      return [
        `The record is at ${diagnosis.at}, not at ${input.name}.`,
        `Most DNS consoles add your domain to whatever you type, so the name ended up doubled — enter just "${relativeName(input.name, input.zone)}" as the Name.`,
      ];
    case "different":
      return [
        `${input.name} points at ${diagnosis.found.join(", ")}, not at ${input.expected}.`,
        "Check for an older record with the same name — replacing the value is not the same as adding a second record.",
      ];
    case "missing":
      return [
        `${input.name} does not resolve yet.`,
        `Add the CNAME ${input.name} -> ${input.expected} and AWS will pick it up on its own — but finish this before creating the distribution: the next screen cannot attach a certificate that is not Issued.`,
      ];
  }
}

function relativeName(hostname: string, zone: string | null): string {
  return zone !== null && hostname.endsWith(`.${zone}`)
    ? hostname.slice(0, -(zone.length + 1))
    : hostname;
}

export function renderDistributionStep(
  input: {
    consoleUrl: string;
    headerName: string;
    originDomain: string;
    storageDomain: string;
  },
  palette: Palette = PLAIN_PALETTE,
): string[] {
  return [
    "② The distribution.",
    "",
    `  ${input.consoleUrl}`,
    "",
    `  Origin domain              ${palette.value(input.originDomain)}`,
    `  Protocol                   ${palette.value("HTTPS only")}`,
    `  Add custom header          ${palette.value(input.headerName)}: the value shown earlier`,
    `  Alternate domain name      ${palette.value(input.storageDomain)}`,
    "  Custom SSL certificate     the certificate from ①",
    `  Viewer protocol policy     ${palette.value("Redirect HTTP to HTTPS")}`,
    `  Allowed HTTP methods       ${palette.value("GET, HEAD")}`,
    `  Cache policy               ${palette.value("CachingOptimized")}`,
    `  Origin request policy      ${palette.value("None")}`,
    "",
    // Forwarding the viewer Host routes the request to the wrong Caddy site.
    "Leave the origin request policy empty. Forwarding the viewer's Host header sends CloudFront's requests to the wrong site on your server, and the protection above stops working.",
    "",
    // The console lets users skip both fields and hides pending certificates from the
    // picker.
    "The console calls the alternate domain name and certificate optional — for this install they are not. A distribution created without them accepts the DNS change at the end and then serves nothing. If the certificate picker is empty, ① has not reached Issued yet: wait for it rather than creating the distribution without it.",
    "",
    // Reusing a distribution requires the secret already configured on its origin.
    `Already have a distribution from an earlier attempt? Do not create a second one: open its origin instead, and make sure ${input.headerName} carries exactly the value shown earlier. A distribution still sending an older value gets a 403 for every download.`,
  ];
}

export function renderIamStep(
  input: {
    consoleUrl: string;
    policy: string;
  },
  palette: Palette = PLAIN_PALETTE,
): string[] {
  return [
    "③ A key that can do exactly one thing: clear this distribution's cache when you publish.",
    "",
    `  ${input.consoleUrl}`,
    "",
    "Create a policy from this JSON, replacing the ARN with the one on the distribution's page:",
    "",
    ...input.policy.split("\n").map((line) => `  ${palette.value(line)}`),
    "",
    "Attach it to a new IAM user, then create an access key for that user.",
    "Nothing broader belongs on this server — not an administrator key, not a general-purpose one.",
    "",
    // AWS reveals the secret only at creation.
    "Did an earlier run get this far? The access key's secret half is shown once by AWS and cannot be looked up again. If it was not saved, open that same IAM user, choose Security credentials, and create a second access key — paste the new pair below, and delete the old key once the install has finished.",
  ];
}

/** The failing host determines the recovery advice. */
/** Wait for issuance so the certificate appears in the distribution picker. */
export function renderCertificateNotIssued(): string[] {
  return [
    "Then this is the place to wait: the next screen needs it.",
    "The distribution's certificate picker only lists certificates that are already Issued — a Pending one is absent, not greyed out. A distribution created without it (and without the alternate domain name next to it) looks finished, and then serves nothing when the download domain moves onto it at the end.",
    "ACM rechecks your DNS every few minutes, so the certificate usually flips to Issued shortly after the CNAME goes live. Confirm here once it does.",
  ];
}

export function renderDistributionNotCreated(): string[] {
  return [
    "Then stay on that screen — the next two questions are the distribution's ID and its domain name, and neither exists yet.",
    "Creating it is immediate; the deploy that follows is not, but the wizard waits for that itself. Confirm here once the distribution is listed.",
  ];
}

export function renderAccessKeyNotCreated(): string[] {
  return [
    "Then finish that first: the next two questions are the key's two halves, and the secret is shown once and never again.",
    "The install proves the key by asking CloudFront to clear this distribution's cache, so a run without one stops at that check rather than here.",
  ];
}

export type CloudFrontProbeProblem =
  | { kind: "not-cloudfront" }
  | { kind: "name-not-claimed"; certificateFor: string | null }
  | { kind: "origin-header-rejected" }
  | { kind: "unhealthy"; status: number }
  | { kind: "origin-unreachable" }
  | { kind: "unprotected"; status: number }
  | { kind: "unreachable" };

export function renderCloudFrontProbeProblem(
  probe: CloudFrontProbeProblem,
  input: {
    distributionDomain: string;
    originDomain: string;
    storageDomain: string;
  },
  palette: Palette = PLAIN_PALETTE,
): string[] {
  switch (probe.kind) {
    case "not-cloudfront":
      return [
        `${input.distributionDomain} answered, but not as a CloudFront distribution.`,
        "Check the distribution domain name was copied correctly, and that the distribution's status is Deployed.",
      ];
    case "origin-unreachable":
      return [
        `Could not reach ${input.originDomain}.`,
        `That is the address on this server that CloudFront fetches from, so a still-deploying distribution is not the cause. Check that ${input.originDomain} still points at this server and that the server is answering.`,
      ];
    case "origin-header-rejected":
      return [
        `${input.distributionDomain} is answering, but it refused this check (403).`,
        "",
        // A new distribution or header change can temporarily return 403 during propagation.
        "Three things cause that, in the order they should be checked:",
        `  1. The distribution is still deploying. If you created it — or edited its custom header — in the last few minutes, wait until it shows Deployed in the Console and check again.`,
        `  2. The secret header does not match, so your server refuses CloudFront's requests the way it refuses anyone else's. On the distribution's page, open Origins, select ${input.originDomain}, and choose Edit. Under "Add custom header", the name must be exactly ${ORIGIN_VERIFY_HEADER} and the value must be exactly the one shown earlier — retype them rather than trusting what is there.`,
        // Even a mistyped cloudfront.net hostname can resolve and return 403.
        `  3. The distribution domain was mistyped. Every .cloudfront.net name answers, so compare ${input.distributionDomain} against the "Distribution domain name" on the distribution's page.`,
        "",
        `Not moving ${input.storageDomain} yet — pointed at the distribution now, every download would get the same 403.`,
      ];
    case "unhealthy":
      return [
        `${input.distributionDomain} answered, but with an error (HTTP ${String(probe.status)}) instead of a healthy response.`,
        `CloudFront is running, but the health check behind it did not pass. Check that ${input.originDomain} is answering from this server, give a just-created distribution a few minutes to settle, and check again.`,
      ];
    case "unprotected":
      return [
        `${input.originDomain} answered a request that had no secret header (it returned ${String(probe.status)}, and should have returned 403).`,
        // An origin reachable without the secret would bypass CloudFront.
        `Check the distribution's custom header is exactly the header name and value shown earlier. Not moving ${input.distributionDomain} into place yet.`,
      ];
    case "name-not-claimed":
      return [
        probe.certificateFor === null
          ? `${input.distributionDomain} is answering, but not for ${input.storageDomain}: asked for that name, it refuses the connection outright.`
          : `${input.distributionDomain} is answering, but not for ${input.storageDomain}: asked for that name, it offers a certificate for ${probe.certificateFor} instead.`,
        "",
        "Two things cause that, and they look identical from here:",
        "  1. The alternate domain name change is still deploying. If you set it recently, wait until the distribution shows Deployed and check again.",
        "  2. The distribution does not have the name. Under General > Settings > Edit, both of these have to be set:",
        `       Alternate domain name      ${palette.value(input.storageDomain)}`,
        "       Custom SSL certificate     the certificate from ①",
        "",
        `Not moving ${input.storageDomain} yet — pointed at the distribution now, every download would fail its HTTPS check.`,
      ];
    case "unreachable":
      return [
        `Could not reach ${input.distributionDomain} yet.`,
        "A new distribution takes a few minutes to deploy. This will keep trying.",
      ];
  }
}

export function renderOriginTlsWaitStep(originDomain: string): string {
  return `waiting for ${originDomain} to finish HTTPS setup (Ctrl+C to stop waiting)`;
}

export function renderOriginTlsWaitDetail(
  originDomain: string,
  seen: "issuing" | "no-answer",
): string {
  return seen === "issuing"
    ? `waiting for ${originDomain} — the certificate is still being issued, retrying`
    : `waiting for ${originDomain} — not answering over HTTPS yet, retrying`;
}

export function renderOriginTlsWaitGaveUp(
  originDomain: string,
  lastSeen:
    | { kind: "refused" }
    | { kind: "unreachable" }
    | { certificateFor: string; kind: "wrong-name" },
): string {
  return lastSeen.kind === "wrong-name"
    ? `gave up waiting — ${originDomain} answers with a certificate for ${lastSeen.certificateFor}, not its own name; checking what is actually there`
    : `gave up waiting for ${originDomain}'s certificate — checking what is actually there`;
}

export function renderCutoverStep(
  input: {
    distributionDomain: string;
    storageDomain: string;
    zone: string | null;
  },
  palette: Palette = PLAIN_PALETTE,
): string[] {
  return [
    "Everything checks out. Now the last change, and downloads start coming from CloudFront.",
    "",
    "Change this one record — the type changes from A to CNAME:",
    `  Type   ${palette.value("CNAME")}`,
    input.zone !== null && input.storageDomain.endsWith(`.${input.zone}`)
      ? `  Name   ${palette.value(input.storageDomain.slice(0, -(input.zone.length + 1)))}   (some consoles want the whole ${input.storageDomain})`
      : `  Name   ${palette.value(input.storageDomain)}`,
    `  Value  ${palette.value(input.distributionDomain)}`,
    "",
    `Leave the other two records alone. ${input.storageDomain} is the only one that moves.`,
  ];
}

export function renderSshTargetIntro(): string[] {
  return [
    "The install runs over SSH, so it needs the same two things you would use to log in to the server yourself: its address, and the account to log in as.",
  ];
}

export function renderSshUserHint(): string[] {
  return [
    "Now the account to log in as. Which one it is depends on where the server came from:",
    "  root      most VPS providers (Hetzner, DigitalOcean, Vultr, Linode, ...), and any server that came with a root password",
    "  ubuntu    Ubuntu images on AWS, Google Cloud, or Oracle Cloud",
    "  ec2-user  Amazon Linux;  admin for Debian on AWS;  opc for Oracle Linux;  azureuser on Azure",
    "If you have logged in to it before, it is the part before the @ in that ssh command.",
  ];
}

export function renderStopRequested(): string {
  return "stopping — finishing this check first";
}

export function renderCutoverWaitStep(storageDomain: string): string {
  return `waiting for the record change to reach ${storageDomain} (Ctrl+C to stop waiting)`;
}

export type CutoverQuietSighting =
  | "no-answer"
  | "still-this-server"
  | "unhealthy";

export function renderCutoverWaitDetail(
  storageDomain: string,
  seen: CutoverQuietSighting | "certificate-name" | "origin-header-rejected",
): string {
  switch (seen) {
    case "no-answer":
      return `waiting for the record change to reach ${storageDomain} — nothing is answering it yet`;
    case "still-this-server":
      return `waiting for the record change to reach ${storageDomain} — still answered by this server`;
    case "certificate-name":
      // A deployment in progress and a missing alternate domain can both serve the old
      // certificate.
      return `waiting — CloudFront answers ${storageDomain} with its own certificate, so it is either still deploying your change or does not have that name set`;
    case "origin-header-rejected":
      // A 403 can be transient while CloudFront deploys changes. It already confirms the DNS
      // cutover.
      return `waiting — CloudFront answers ${storageDomain} but relays a 403, so it is either still deploying a recent change or the distribution's secret header does not match`;
    case "unhealthy":
      return `waiting — CloudFront answers ${storageDomain}, but the health check behind it is failing`;
  }
}

export function renderCutoverStopped(
  storageDomain: string,
  seen: CutoverQuietSighting,
): string {
  switch (seen) {
    case "still-this-server":
      // Only reassure users while downloads still reach the old origin.
      return `Stopped waiting. ${storageDomain} was still answered by this server — downloads keep working from it until your record change spreads.`;
    case "no-answer":
      return `Stopped waiting. Nothing was answering ${storageDomain} yet.`;
    case "unhealthy":
      // Once CloudFront answers, a failed probe can mean downloads are already broken.
      return `Stopped waiting. CloudFront was answering ${storageDomain}, but the health check behind it was failing.`;
  }
}

/** Tailor the timeout advice to the observed DNS and proxy state. */
export function renderCutoverTimedOut(
  input: {
    distributionDomain: string;
    originDomain: string;
    storageDomain: string;
  },
  seen: CutoverQuietSighting,
  palette: Palette = PLAIN_PALETTE,
): string[] {
  switch (seen) {
    case "still-this-server":
      return [
        `${input.storageDomain} is still answering from this server. DNS changes can take a few minutes; downloads keep working from the server until it catches up.`,
      ];
    case "no-answer":
      return [
        `Nothing is answering ${input.storageDomain} — the name currently points at nothing, so downloads over it are failing right now.`,
        "",
        "Check the record you changed. All three have to hold:",
        `  Type      ${palette.value("CNAME")} — not A or AAAA; the distribution has no fixed address to point one at`,
        `  Value     ${palette.value(input.distributionDomain)}, exactly — nothing added in front, no https://, no path`,
        "  Status    the distribution shows Deployed in the Console",
        "",
        `If downloads need to work in the meantime, point ${input.storageDomain} back at this server with its old A record and move it again once the record is right.`,
      ];
    case "unhealthy":
      return [
        `CloudFront answers ${input.storageDomain}, but the health check behind it is failing: CloudFront is relaying an error from your server, so downloads over it are failing right now.`,
        "",
        `On the distribution's page, open Origins, select the origin, and choose Edit. All three have to match:`,
        `  Origin domain     ${palette.value(input.originDomain)}`,
        `  Protocol          ${palette.value("HTTPS only")}`,
        `  Custom header     ${palette.value(ORIGIN_VERIFY_HEADER)}, with the value shown earlier`,
        "",
        "Nothing needs to change in DNS — downloads recover on their own once the origin settings are right and the distribution shows Deployed.",
      ];
  }
}

export function renderCutoverCertificateMismatch(
  input: {
    distributionDomain: string;
    storageDomain: string;
  },
  palette: Palette = PLAIN_PALETTE,
): string[] {
  return [
    `${input.storageDomain} reaches CloudFront, but CloudFront is answering it with its own certificate for *.cloudfront.net rather than one for your name — so downloads over that name are failing their HTTPS check right now.`,
    "",
    "Two things cause that, and they look identical from here:",
    `  1. The distribution is still deploying. If you set the alternate domain name recently, wait until it shows Deployed and check again — this is the usual answer.`,
    `  2. The distribution does not have the name. Under General > Settings > Edit, both of these have to be set:`,
    `       Alternate domain name      ${palette.value(input.storageDomain)}`,
    "       Custom SSL certificate     the certificate you created in step ①",
    "",
    "The certificate has to be Issued in us-east-1 before the distribution will offer it — a certificate still validating does not appear in that picker at all.",
    "",
    `If downloads need to work in the meantime, point ${input.storageDomain} back at this server with its old A record and move it again once the distribution is Deployed.`,
    "",
    `Nothing else is wrong: ${input.distributionDomain} is answering, and your server is refusing unverified requests as it should.`,
  ];
}

/**
 * A 403 can mean the new configuration is still deploying or the origin secret changed after
 * the probe.
 */
export function renderCutoverOriginRejection(input: {
  distributionDomain: string;
  originDomain: string;
  storageDomain: string;
}): string[] {
  return [
    `${input.storageDomain} now reaches CloudFront — but downloads over it are being refused (403).`,
    "",
    "Two things cause that, and they look identical from here:",
    `  1. The distribution is still deploying. If you created it — or edited its custom header — in the last few minutes, CloudFront answers 403 until the change reaches every edge; this clears on its own. Wait until the Console shows Deployed.`,
    `  2. The secret header does not match, so your server refuses CloudFront's requests the way it refuses anyone else's. On the distribution's page, open Origins, select ${input.originDomain}, and choose Edit. Under "Add custom header", the name must be exactly ${ORIGIN_VERIFY_HEADER} and the value must be exactly the one shown earlier — retype them rather than trusting what is there.`,
    "",
    `Nothing needs to change in DNS — downloads recover on their own once the distribution is Deployed and the header matches.`,
  ];
}

export function renderCloudFrontNextSteps(input: {
  storageDomain: string;
}): string[] {
  return [
    "To confirm the cache is working, publish a release and request the same file twice:",
    `  curl -sI https://${input.storageDomain}/codemagic-patch/<app>/meta.json | grep -i x-cache`,
    "",
    "Expect Miss from cloudfront, then Hit from cloudfront.",
    "",
    // Expected, and alarming if unexplained: the viewer name now resolves to
    // CloudFront, so HTTP-01 renewal for that name can no longer complete.
    `Your server's logs will warn that it cannot renew a certificate for ${input.storageDomain}. That is expected now that the name points at CloudFront, and it is harmless.`,
  ];
}

export function renderGuidedStorage(input: {
  kind: "r2" | "s3" | "gcs"; publicBucket: string; internalBucket: string;
  region: string; project?: string; accountId?: string; downloadDomain?: string;
}): { buckets: string[]; credentials: string[]; verification: string } {
  const pair = `public: ${input.publicBucket}; internal: ${input.internalBucket}`;
  if (input.kind === "r2") return {
    buckets: [
      `1. Open https://dash.cloudflare.com/${input.accountId}/r2/overview. Enable R2 if needed, then create or select these buckets: ${pair}.`,
      `2. Under ${input.publicBucket} → Settings → Custom Domains, connect ${input.downloadDomain} in this account's active Cloudflare zone. Wait for Active. Disable r2.dev on both buckets; leave the internal bucket without any custom domain.`,
      `3. In the download zone → Rules → Cache Rules, create a hostname rule for http.host eq "${input.downloadDomain}". Choose Eligible for cache and respect origin Cache-Control and Browser TTL; do not override Edge TTL.`,
    ],
    credentials: [
      `4. Create or reuse one account-owned runtime API token at https://dash.cloudflare.com/${input.accountId}/api-tokens. Include Account → Workers R2 Storage → Read, Account → Workers R2 Storage Bucket Item → Write for both buckets, Zone → Zone → Read and Zone → Cache Purge for the download zone. The link pre-fills R2 Read, Zone Read and Cache Purge; add Bucket Item Write manually. R2 Read also allows reading objects across this account. Paste the token once; the wizard derives its S3 credentials and reuses it for zone/privacy verification and cache purge. Keep this runtime token; it is saved for the server and is not revoked after installation. Existing explicit S3 keys are still accepted.`,
    ],
    verification: "5. After you finish these steps, the wizard writes and reads test objects, verifies download/cache purge, and checks private access. Correct console settings and retry here if a check fails. Existing bucket policies are never changed automatically.",
  };
  if (input.kind === "s3") return {
    buckets: [
      `1. Open https://s3.console.aws.amazon.com/s3/buckets?region=${input.region}. Create or select ${pair}, in ${input.region}. Public object reads must be allowed by your account/organization. Do not disable account-wide Block Public Access.`,
      `2. For ${input.publicBucket}, keep BlockPublicAcls and IgnorePublicAcls enabled; disable only bucket-level BlockPublicPolicy and RestrictPublicBuckets. In Permissions → Bucket policy, allow anonymous s3:GetObject on arn:aws:s3:::${input.publicBucket}/* and deny it on arn:aws:s3:::${input.publicBucket}/_internal/*. Do not grant anonymous ListBucket. The exact policy is printed below.`,
      `3. For ${input.internalBucket}, keep all four Block Public Access settings enabled. No public-read policy, website or public CDN should expose it.`,
    ],
    credentials: [
      "4. At https://console.aws.amazon.com/iam/home#/users, create/select a dedicated runtime user. Attach the printed bucket-scoped policy. Under Security credentials → Create access key, copy the access key ID and secret when prompted. Use a permanent key, not an expiring SSO/STS credential.",
    ],
    verification: "5. The wizard verifies both runtime read/write paths, public downloads and anonymous access restrictions. Console corrections can be reverified without starting again.",
  };
  return {
    buckets: [
      `1. Open https://console.cloud.google.com/storage/browser?project=${input.project}. Create or select ${pair}, location ${input.region}, Uniform bucket-level access enabled. Project/organization Public Access Prevention must allow the public bucket; existing keys do not bypass it.`,
      `2. For ${input.publicBucket}, keep Public Access Prevention inherited (not enforced). Under Permissions → Grant access, grant allUsers the role Storage Legacy Object Reader (roles/storage.legacyObjectReader). This permits storage.objects.get without listing. Do not use Storage Object Viewer, which includes listing.`,
      `3. For ${input.internalBucket}, enforce Public Access Prevention and remove any allUsers/allAuthenticatedUsers grant.`,
    ],
    credentials: [
      `4. At https://console.cloud.google.com/iam-admin/serviceaccounts?project=${input.project}, create/select a runtime service account. On each of the two buckets, grant it Storage Object Admin. Do not grant project-wide object access.`,
      "5. Under the service account → Keys → Add key → JSON, download its runtime key and give the wizard the local file path. If key creation is prohibited, obtain an administrator-approved exception or an existing usable runtime key; the console cannot bypass the policy.",
    ],
    verification: "6. The wizard verifies runtime read/write, public downloads and private/listing restrictions. Correct console settings and retry here if needed.",
  };
}

export function renderCloudConnectorStorageSetup(input: { zone: string; domain: string; origin: string; provider: string }): string {
  return `Cloud Connector (Beta), console setup:\n1. At https://dash.cloudflare.com → ${input.zone} → Rules → Cloud Connector, create a rule named Patch ${input.domain}. Provider: ${input.provider}. Bucket endpoint: ${input.origin}. Match expression: http.host eq "${input.domain}". Deploy the rule; keep object paths unchanged.\n2. Accept Cloud Connector's offer to create a proxied DNS record for ${input.domain}. If it is not offered, use DNS → Records → CNAME: name ${input.domain}, target ${input.origin}, Proxied. Wait for Universal SSL to cover ${input.domain}.\n3. Under Rules → Cache Rules, create a separate rule for http.host eq "${input.domain}". Set Eligible for cache, respect origin Cache-Control and Browser TTL, and do not override Edge TTL.\n4. The following runtime token needs only Zone Read and Cache Purge. The object verification checks delivery, cache hit, purge freshness, internal privacy and listing denial after these settings are deployed. Cloud Connector itself does not add a bucket prefix or URL rewrite.`;
}

export function renderR2SetupCredential(accountId: string): string {
  return `Create a disposable account-owned API token in account ${accountId}. The link pre-fills Account API Tokens / Edit, Workers R2 Storage / Edit, Zone / Cache Rules / Edit, Zone / Read and Cache Purge. Before creating it, also add Account → Workers R2 Storage Bucket Item → Write. Review all permissions and restrict zone resources to the download zone. Enable R2 billing before continuing. Do not use a user token or the runtime purge token. This setup token will be revoked after setup and verification finish.`;
}

export function renderGcpSetupCredential(project: string): string {
  return `At https://console.cloud.google.com/iam-admin/serviceaccounts?project=${project}, select a dedicated setup service account → Keys → Add key → JSON. It needs Storage Admin, Service Account Admin and Service Account Key Admin for setup, plus permission to read relevant organization policy. Supply an explicitly disposable key; it will be revoked. A key-creation policy block requires administrator action, not a console workaround.`;
}
