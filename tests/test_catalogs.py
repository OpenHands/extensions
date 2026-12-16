import json
import re
import subprocess
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]


def load_catalog_entries(relative_path: str, pattern: str = "*.json"):
    """Integrations are `<id>.json`; automations are `<id>/manifest.json`."""
    entries = []
    for entry_path in sorted((ROOT / relative_path).glob(pattern)):
        entry = json.loads(entry_path.read_text())
        expected_id = (
            entry_path.parent.name
            if entry_path.name == "manifest.json"
            else entry_path.stem
        )
        assert entry["id"] == expected_id
        entries.append(entry)
    return entries


def test_catalog_ids_are_unique_and_automations_reference_things_that_exist():
    integrations = load_catalog_entries("integrations/catalog")
    automations = load_catalog_entries("automations/catalog", "*/manifest.json")

    integration_ids = [entry["id"] for entry in integrations]
    automation_ids = [entry["id"] for entry in automations]

    assert len(integration_ids) == len(set(integration_ids))
    assert len(automation_ids) == len(set(automation_ids))

    known_integration_ids = set(integration_ids)
    for automation in automations:
        # May be empty: an automation that needs nothing connected says so with
        # an empty object rather than by leaving the key out. What it may not do
        # is name an integration that does not exist.
        required = automation["requires"]["integrations"]
        assert set(required) - known_integration_ids == set()

        # The launch command is looked up from this skill rather than stored on
        # the entry, so a broken link is a card that launches nothing.
        skill = automation.get("skill", automation["id"])
        assert (ROOT / "skills" / skill / "SKILL.md").is_file(), (
            f"{automation['id']}: skill '{skill}' has no SKILL.md"
        )


def test_catalog_entries_have_required_fields():
    for entry in load_catalog_entries("integrations/catalog"):
        assert entry["id"]
        assert entry["name"]
        assert entry["description"]
        # iconBg/iconColor are optional UI styling hints (OAuth-only entries may
        # ship without a bespoke icon background).
        assert "iconBg" not in entry or entry["iconBg"]
        assert entry["connectionOptions"]
        for option in entry["connectionOptions"]:
            assert option["id"]
            assert option["provider"] in {"mcp", "http"}
            assert option["auth"]["strategy"] in {
                "none",
                "api_key",
                "bearer",
                "basic",
                "oauth2",
            }
            if option["provider"] == "mcp":
                assert option["transport"]["kind"] in {"stdio", "shttp", "sse"}
                if option["transport"]["kind"] == "stdio":
                    assert option["transport"]["serverName"]
                    assert option["transport"]["command"]
                    assert isinstance(option["transport"]["args"], list)
                else:
                    assert option["transport"]["url"].startswith("https://")

    for entry in load_catalog_entries("automations/catalog", "*/manifest.json"):
        assert entry["id"]
        assert entry["name"]
        assert entry["exampleImplementation"]
        assert isinstance(entry["popularityRank"], int)
        assert isinstance(entry["estimatedSetupMinutes"], int)


def test_remote_no_auth_mcp_entries_are_intentionally_public():
    public_remote_mcp_ids = {"cloudflare-docs", "deepwiki", "huggingface"}

    actual = set()
    for entry in load_catalog_entries("integrations/catalog"):
        for option in entry["connectionOptions"]:
            transport = option.get("transport", {})
            # An option with `headerFields` still requires the user to supply
            # credentials (just via named headers, e.g. Datadog's
            # DD-API-KEY/DD-APPLICATION-KEY), so it is NOT "public/no-auth".
            has_header_credentials = bool(transport.get("headerFields"))
            if (
                option["provider"] == "mcp"
                and option["auth"]["strategy"] == "none"
                and not has_header_credentials
                and transport.get("url", "").startswith("https://")
            ):
                actual.add(entry["id"])
                assert transport["kind"] == "shttp"

    assert actual == public_remote_mcp_ids


def test_datadog_mcp_uses_documented_api_key_headers():
    datadog = next(
        entry
        for entry in load_catalog_entries("integrations/catalog")
        if entry["id"] == "datadog"
    )
    api_option = next(
        option for option in datadog["connectionOptions"] if option["id"] == "api"
    )

    assert [
        field["key"] for field in api_option["transport"]["headerFields"]
    ] == ["DD-API-KEY", "DD-APPLICATION-KEY"]


def test_azure_devops_uses_official_remote_and_pat_connections():
    entries = {
        entry["id"]: entry for entry in load_catalog_entries("integrations/catalog")
    }
    entry = entries["azure-devops"]
    remote, pat = entry["connectionOptions"]

    # Let MCP discovery select tenant-specific OAuth metadata and scopes.
    # Hard-coded provider endpoints route Canvas away from MCP OAuth discovery.
    assert remote["provider"] == "mcp"
    assert remote["auth"] == {"strategy": "oauth2"}
    assert remote["transport"] == {
        "kind": "shttp",
        "url": "https://mcp.dev.azure.com/",
        "urlEditable": True,
    }

    assert pat["provider"] == "mcp"
    assert pat["auth"]["strategy"] == "api_key"
    transport = pat["transport"]
    assert transport["kind"] == "stdio"
    assert transport["serverName"] == "azure-devops"
    assert transport["command"] == "npx"
    assert transport["args"] == ["-y", "@azure-devops/mcp", "--authentication", "pat"]
    (organization,) = transport["argFields"]
    assert (organization["key"], organization["type"], organization["required"]) == (
        "organization", "text", True,
    )
    (credential,) = transport["envFields"]
    assert (credential["key"], credential["type"], credential["required"]) == (
        "PERSONAL_ACCESS_TOKEN", "password", True,
    )
    assert "base64" in credential["helperText"]
    assert "<email>:<PAT>" in credential["helperText"]
    assert "app registration" in entry["notes"]


def test_azure_devops_logo_is_shipped_with_the_catalog():
    entry = next(
        entry for entry in load_catalog_entries("integrations/catalog")
        if entry["id"] == "azure-devops"
    )
    logo_path = "integrations/icons/azure-devops.svg"
    assert entry["logoUrl"] == (
        f"https://cdn.jsdelivr.net/gh/OpenHands/extensions/{logo_path}"
    )
    assert "<svg" in (ROOT / logo_path).read_text()


def test_credential_fields_have_helper_text_and_link():
    """All password fields must have helperText plus a link (either a helperLink field or a
    markdown link embedded in helperText) so users know how to get credentials."""
    markdown_link_re = re.compile(r"\[.+?\]\(https://[^)]+\)")

    for entry in load_catalog_entries("integrations/catalog"):
        for option in entry["connectionOptions"]:
            transport = option.get("transport", {})
            for field_group in ("envFields", "argFields", "headerFields"):
                for field in transport.get(field_group, []):
                    if field.get("type") == "password":
                        field_key = field.get("key", "<unknown>")
                        assert "helperText" in field, (
                            f"{entry['id']}: password field '{field_key}' is missing helperText"
                        )
                        assert field["helperText"], (
                            f"{entry['id']}: password field '{field_key}' has empty helperText"
                        )
                        has_helper_link = field.get("helperLink", "").startswith("https://")
                        has_inline_link = bool(markdown_link_re.search(field["helperText"]))
                        assert has_helper_link or has_inline_link, (
                            f"{entry['id']}: password field '{field_key}' must have a helperLink "
                            f"or a markdown link in helperText"
                        )


def test_posthog_catalog_prefers_oauth_with_safe_mcp_defaults():
    posthog = next(
        entry for entry in load_catalog_entries("integrations/catalog")
        if entry["id"] == "posthog"
    )

    assert [option["id"] for option in posthog["connectionOptions"]] == [
        "oauth",
        "api-key",
    ]

    oauth = posthog["connectionOptions"][0]
    assert oauth["provider"] == "mcp"
    assert oauth["transport"] == {
        "kind": "shttp",
        "url": "https://mcp.posthog.com/mcp?readonly=true",
        "urlEditable": True,
    }
    oauth_config = oauth["auth"]["oauth"]
    assert oauth_config["authorizationUrl"] == (
        "https://oauth.posthog.com/oauth/authorize/"
    )
    assert oauth_config["tokenUrl"] == "https://oauth.posthog.com/oauth/token/"
    assert oauth_config["registrationUrl"] == (
        "https://oauth.posthog.com/oauth/register/"
    )
    assert oauth_config["pkce"] is True
    assert oauth_config["clientAuthentication"] == "none"
    assert oauth_config["additionalAuthorizationParams"] == {
        "resource": "https://mcp.posthog.com/mcp"
    }
    assert oauth_config["additionalTokenParams"] == {
        "resource": "https://mcp.posthog.com/mcp"
    }
    assert "query:read" in oauth_config["scopes"]
    assert all(not scope.endswith(":write") for scope in oauth_config["scopes"])

    api_key = posthog["connectionOptions"][1]
    assert api_key["auth"]["strategy"] == "bearer"
    assert api_key["auth"]["credentialSecretName"] == "POSTHOG_PERSONAL_API_KEY"
    assert api_key["auth"]["saveCredentialAsSecretByDefault"] is True


def test_node_package_exports_catalogs():
    script = """
      import { INTEGRATION_CATALOG, AUTOMATION_CATALOG } from './index.js';
      if (!Array.isArray(INTEGRATION_CATALOG) || INTEGRATION_CATALOG.length === 0) process.exit(1);
      if (!Array.isArray(AUTOMATION_CATALOG) || AUTOMATION_CATALOG.length === 0) process.exit(1);
      if (!INTEGRATION_CATALOG.some((entry) => entry.id === 'github')) process.exit(1);
      if (!AUTOMATION_CATALOG.some((entry) => entry.id === 'github-pr-reviewer')) process.exit(1);
    """
    subprocess.run(["node", "--input-type=module", "-e", script], cwd=ROOT, check=True)


def test_no_default_tool_in_catalog():
    """The defaultTool field was removed; tools now come from MCP tools/list or
    HTTP OpenAPI regeneration. No connection option may carry it."""
    offenders = []
    for entry in load_catalog_entries("integrations/catalog"):
        for option in entry["connectionOptions"]:
            http_cfg = option.get("http", {})
            if "defaultTool" in http_cfg:
                offenders.append(f"{entry['id']}.{option['id']}")
    assert not offenders, f"defaultTool still present in: {offenders}"


def test_http_connectors_have_openapi_url():
    """An HTTP connector without an openApiUrl has no tool-discovery path once
    defaultTool is gone, so every HTTP option must ship an openApiUrl."""
    offenders = []
    for entry in load_catalog_entries("integrations/catalog"):
        for option in entry["connectionOptions"]:
            if option["provider"] == "http":
                http_cfg = option.get("http", {})
                url = http_cfg.get("openApiUrl")
                if not url or not url.startswith("https://"):
                    offenders.append(f"{entry['id']}.{option['id']}")
    assert not offenders, f"HTTP options missing openApiUrl: {offenders}"


def _installable_option(entry):
    """First option a local Agent Canvas install can use — the GUI filters out
    provider-OAuth options (isLocallyInstallableMcpOption in agent-canvas)."""
    for option in entry["connectionOptions"]:
        if option["auth"]["strategy"] != "oauth2":
            return option
    raise AssertionError(f"{entry['id']}: no locally installable connection option")


def test_daily_workflow_entries_are_locally_installable():
    """GitHub, Linear, and Slack back the daily-workflow release (OSS-5193):
    each must keep a non-OAuth MCP option that local Agent Canvas can install,
    with the connectivity details its Test-connection probe relies on."""
    entries = {e["id"]: e for e in load_catalog_entries("integrations/catalog")}

    for entry_id, option_id in (("github", "api"), ("linear", "api-key"), ("slack", "user-token")):
        entry = entries[entry_id]
        assert entry["docsUrl"].startswith("https://")
        option = _installable_option(entry)
        assert option["id"] == option_id
        assert option["provider"] == "mcp"

    github = _installable_option(entries["github"])
    assert github["transport"]["kind"] == "shttp"
    assert github["transport"]["url"] == "https://api.githubcopilot.com/mcp/"
    assert github["auth"]["credentialSecretName"] == "GITHUB_PERSONAL_ACCESS_TOKEN"

    linear = _installable_option(entries["linear"])
    assert linear["transport"]["kind"] == "shttp"
    assert linear["transport"]["url"] == "https://mcp.linear.app/mcp"

    slack = _installable_option(entries["slack"])
    assert slack["transport"]["kind"] == "shttp"
    assert slack["transport"]["url"] == "https://mcp.slack.com/mcp"
    assert slack["auth"]["strategy"] == "bearer"
    assert slack["auth"]["credentialSecretName"] == "SLACK_MCP_USER_TOKEN"


def test_daily_workflow_entries_state_scopes_and_setup_paths():
    """The locally installable options must state the required scopes and link a
    public setup path (OSS-5193). The OAuth options' scope lists never reach a
    local Canvas install, so this metadata has to live on these options."""
    entries = {e["id"]: e for e in load_catalog_entries("integrations/catalog")}

    github_help = _installable_option(entries["github"])["auth"]["credentialHelp"]
    assert re.search(r"\brepo\b", github_help)
    assert "read:user" in github_help
    assert re.search(r"\[.+?\]\(https://github\.com/settings[^)]*\)", github_help)

    linear_help = _installable_option(entries["linear"])["auth"]["credentialHelp"]
    assert "Bearer" in linear_help
    assert re.search(r"\[.+?\]\(https://linear\.app/settings[^)]*\)", linear_help)

    slack_hint = entries["slack"]["installHint"]
    for scope in (
        "channels:history",
        "channels:read",
        "chat:write",
        "reactions:write",
        "search:read.public",
        "users:read",
    ):
        assert scope in slack_hint, f"slack installHint missing user-token scope {scope}"
    assert "https://docs.slack.dev/ai/slack-mcp-server/" in slack_hint


def test_linear_offers_oauth_sign_in_through_its_mcp_server():
    """mcp.linear.app rejects every request that carries no credential, so an
    install without an API key has to go through OAuth. Install dialogs only run
    the OAuth flow the MCP server drives itself (discovery and dynamic client
    registration) and skip an option that lists provider endpoints, so Linear
    needs an option of that kind, ahead of the API key one (OHE-4440)."""
    # Arrange
    linear = next(
        entry
        for entry in load_catalog_entries("integrations/catalog")
        if entry["id"] == "linear"
    )

    # Act
    options = {option["id"]: option for option in linear["connectionOptions"]}

    # Assert
    assert list(options) == ["oauth", "mcp", "api-key"]
    assert options["mcp"]["provider"] == "mcp"
    assert options["mcp"]["transport"] == {
        "kind": "shttp",
        "url": "https://mcp.linear.app/mcp",
    }
    assert options["mcp"]["auth"] == {
        "strategy": "oauth2",
        "oauth": {"clientAuthentication": "none"},
    }


def test_linear_api_key_option_requires_the_key():
    """Outside OAuth, mcp.linear.app answers 401 to a request without a
    credential, so the API key option must not present its key as optional
    (OHE-4440)."""
    # Arrange
    linear = next(
        entry
        for entry in load_catalog_entries("integrations/catalog")
        if entry["id"] == "linear"
    )

    # Act
    api_key = next(
        option for option in linear["connectionOptions"] if option["id"] == "api-key"
    )

    # Assert
    assert not api_key["transport"].get("apiKeyOptional")
    assert not api_key["auth"].get("apiKeyOptional")
    assert "optional" not in api_key["auth"]["credentialHelp"].lower()
