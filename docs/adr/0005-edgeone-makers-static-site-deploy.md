# ADR 0005: EdgeOne Makers Deploys The Same Browser-Static Artifact As GitHub Pages

## Status

Accepted

## Context

Tuckmark publishes the owner-facing Web app as a static `browser-static` bundle
on GitHub Pages through `.github/workflows/pages.yml`. The site is a PWA with
relative asset URLs, a `404.html` SPA recovery entry, `version.json`, and footer
build/release metadata. The owner also uses EdgeOne Makers direct-upload
projects for static sites and needs the same site deployed there without forking
the build.

## Decision

- `.github/workflows/pages.yml` builds `apps/web/dist` once and uploads
  provider-specific artifacts for GitHub Pages and EdgeOne Makers, so both
  deployments consume the same build output without rebuilding.
- EdgeOne deployment runs from the same `main` push or main-ref dispatch as
  Pages, never from pull requests. The workflow does not cancel in-flight runs,
  so a production EdgeOne deployment is not interrupted mid-upload.
- The EdgeOne job stages the artifact outside the repository and invokes the
  pinned EdgeOne CLI through `.github/scripts/deploy-edgeone.sh` with
  `EDGEONE_API_TOKEN` (repository secret) and `EDGEONE_PROJECT_NAME` (repository
  variable).
- The helper classifies provider failures by visible evidence and retries only
  bounded preflight transport failures. Failures with visible post-upload,
  deployment-creation, or remote-acceptance evidence are classified
  `deployment_ambiguous` and stop for owner-led recovery; output-capture
  failures also stop without automatic retry but may be reported as
  `auth_or_endpoint_ambiguous`.
- Custom domain binding, certificates, and DNS cutover remain owner-side. The
  preset `*.edgeone.run` domain is token-gated and is not the public entrypoint.

## Consequences

- Both hosts serve the same build metadata, PWA assets, relative URLs, and SPA
  recovery behavior.
- GitHub Pages and EdgeOne deployments are independent jobs over one build
  output, and provider upload failures are isolated so one provider's failure
  does not hide or block the other provider's deployment.
- Public access through the Tuckmark custom domain requires an owner-side
  EdgeOne custom domain binding and DNS cutover.
