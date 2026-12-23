# AWS Widgets Forge

This directory contains a minimal Forge successor for AWS Widgets. It is not a
production cutover or Marketplace submission. Develop it only with a separate,
unlisted Forge app and an approved development Confluence site.

## Product scope

The app keeps the existing Connect key and `aws-widget-macro` key for
Marketplace adoption. It provides one installation-wide access-key/secret-key
setting, manual macro configuration (`region`, `resource type`, and exact
`resource ID`), and read-only EC2, S3, Lambda, ECS, and DynamoDB views.

It intentionally does not import legacy credentials or macro settings, list
AWS resources, paginate results, accept session tokens, or offer multi-account
or per-user credentials. Administrators re-enter credentials and authors
reconfigure retained macros manually.

## Security boundary

Credentials are stored only with Forge KVS secret storage. AWS SDK calls run
only in the resolver; browser code never receives a stored credential or raw
AWS response. The resolver authorizes its module, validates fixed regions,
resource types, and identifiers, uses bounded calls, emits safe error envelopes
and logs no secrets or resource payloads. The manifest requests only
`storage:app` plus backend AWS and Mixpanel egress.

## Usage measurement

If the deployment environment has the separately configured `MIXPANEL_TOKEN`,
the app sends these events to Mixpanel:

| Event | When | Own fields |
|---|---|---|
| `macro_viewed` | Once per view, after the reader sees the first result | `service`, `result` |
| `credential_save_succeeded` | An administrator saved the AWS credential | none |
| `credential_save_failed` | The credential was not saved | none |

`service` is `ec2`, `s3`, `lambda`, `ecs`, `dynamodb` or `unknown`. `result` is:

| `result` | `service` | What the reader saw |
|---|---|---|
| `unconfigured` | `unknown` | The macro has no usable region, type or resource |
| `unconfigured` | a service | The macro is set, but the site has no AWS credential |
| `read_failed` | a service | An error, or a card with nothing more than the configured name |
| `read_failed` | `unknown` | Forge did not provide the macro context |
| `displayed` | a service | At least one field that came from AWS |

Every event also carries `product_type` (`aws-widgets`), `is_internal`, the time,
a random event ID, and a random identifier for the installation, held as a Forge
secret. Count sites with unique `distinct_id` where `is_internal` is false.
`is_internal` is true for the vendor's own sites and for every environment except
production.

Events never include credentials, AWS account or resource identifiers, regions,
page contents, site names, cloud IDs, user identifiers or error details.

The browser never waits for tracking. The resolver stops a delivery after three
seconds and ignores its failure. Without the token, tracking is disabled.

## Verification

From this directory, with Node 24 and npm 11:

```sh
npm ci
npm run lint
npm run typecheck
npm run unit
npm run build
npm run test:browser # needs Google Chrome and the build output
npm run forge:lint
```

Do not deploy production, publish the Marketplace listing, or retire Connect
as part of local development.
