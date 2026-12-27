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

- `.github/workflows/pages.yml` uploads `apps/web/dist` once, and both the
  GitHub Pages deploy and the EdgeOne Makers deploy consume that artifact.
- EdgeOne deployment runs from the same `main` push or main-ref dispatch as
  Pages, never from pull requests.
- The EdgeOne job stages the artifact outside the repository and invokes the
  pinned EdgeOne CLI through `.github/scripts/deploy-edgeone.sh` with
  `EDGEONE_API_TOKEN` (repository secret) and `EDGEONE_PROJECT_NAME` (repository
  variable).
- The helper classifies provider failures by visible evidence and retries only
  bounded preflight transport failures. Any failure after upload, deployment
  creation, or remote acceptance is `deployment_ambiguous` and stops for
  owner-led recovery.
- Custom domain binding, certificates, and DNS cutover remain owner-side. The
  preset `*.edgeone.run` domain is token-gated and is not the public entrypoint.

## Consequences

- Both hosts serve the same build metadata, PWA assets, relative URLs, and SPA
  recovery behavior.
- GitHub Pages and EdgeOne deployments are independent jobs over one build
  artifact, so one provider's failure does not hide the other provider's state.
- Public access through the Tuckmark custom domain requires an owner-side
  EdgeOne custom domain binding and DNS cutover.
