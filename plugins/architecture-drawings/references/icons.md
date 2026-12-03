# Icons: how to find them, plus the traps

> **Plugin root (`<plugin-root>`):** In Claude Code, `<plugin-root>` is `${CLAUDE_PLUGIN_ROOT}`. In Antigravity (where `${CLAUDE_PLUGIN_ROOT}` is not substituted), `<plugin-root>` is the `architecture-drawings/` plugin root directory (one directory above this `references/` folder). On Windows, use `python` or `py -3` if `python3` is not on `PATH`.

`--find` is the source of truth. It searches the AWS4 and Azure icon sets in the installed draw.io by stencil name and display name, ranks exact matches first, and prints what you need to use the icon:

```bash
python3 "<plugin-root>/scripts/validate_drawio.py" --find "notification" "service bus" sts
```

- **AWS results** give `resIcon=mxgraph.aws4.<name>`, the official family `fillColor`, the display name, and whether it's a `[service]` or `[resource]` icon.
- **Azure results** give the `image=` path, plus the width and height at the house size (longest side 64).

If a term finds nothing, try the service's full name (`route table`, not `udr`) or a shorter word.

## Baseline (no lookup needed)

| AWS | `resIcon` | Fill | Azure | `image=img/lib/azure2/…` | W×H |
|---|---|---|---|---|---|
| Lambda | `lambda` | `#ED7100` | Virtual network | `networking/Virtual_Networks.svg` | 64×38 |
| ECS | `ecs` | `#ED7100` | Load Balancer | `networking/Load_Balancers.svg` | 64×64 |
| SQS | `sqs` | `#E7157B` | Azure Firewall | `networking/Firewalls.svg` | 64×54 |
| SNS | `sns` | `#E7157B` | ExpressRoute | `networking/ExpressRoute_Circuits.svg` | 64×59 |
| EventBridge | `eventbridge` | `#E7157B` | Private Endpoint | `networking/Private_Endpoint.svg` | 64×59 |
| DynamoDB | `dynamodb` | `#C925D1` | AKS | `containers/Kubernetes_Services.svg` | 64×56 |
| S3 | `s3` | `#7AA116` | Service Bus | `integration/Service_Bus.svg` | 64×57 |
| Network Firewall | `network_firewall` | `#DD344C` | Key Vault | `security/Key_Vaults.svg` | 64×64 |
| Secrets Manager | `secrets_manager` | `#DD344C` | Managed identity | `identity/Managed_Identities.svg` | 64×61 |
| ALB | `application_load_balancer` | `#8C4FFF` | Log Analytics | `management_governance/Log_Analytics_Workspaces.svg` | 64×64 |
| Cloud WAN | `cloud_wan` | `#8C4FFF` | Subscription (zone corner) | `general/Subscriptions.svg` | 13×20 |
| Transit Gateway | `transit_gateway` | `#8C4FFF` | Subnet | `networking/Subnet.svg` | 64×38 |

## Traps

| Want | Use | Not |
|---|---|---|
| AWS SNS | `sns` | `simple_notification_service` (doesn't exist; renders blank) |
| AWS CloudWatch | `cloudwatch_2` (the service icon) | `cloudwatch` works too, but has no family colour in `--find` |
| AWS interface VPC endpoint | `endpoints` ("Endpoints", networking) | `endpoint` (an API Gateway endpoint) |
| AWS PrivateLink as a service | `vpc_privatelink` | `privatelink` (a stencil with no family colour in `--find`) |
| AWS private hosted zone | `hosted_zone` (a specific zone), or `route_53` for the service | - |
| Azure AKS | `containers/Kubernetes_Services.svg` | `compute/…` (a near-duplicate) |
| Azure Service Bus | `integration/Service_Bus.svg` | `general/…` (a variant with a different size) |
| Azure Log Analytics | `management_governance/…` | `analytics/…` (a variant in another category) |
| Azure Entra ID | `identity/Azure_Active_Directory.svg` | There is no `Entra_ID.svg` |
| Azure private DNS zone | `networking/DNS_Zones.svg`, labelled "Private DNS zone" | there's no separate private-zone icon |
| Azure route table / UDR | `networking/Route_Tables.svg` (it looks like a person; that's the official icon) | - |
| AKS pods, Container Insights | no official icon: a grey generic box for pods, and an edge label or `management_governance/Monitor.svg` for Container Insights | - |
