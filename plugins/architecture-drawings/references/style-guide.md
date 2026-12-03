# Architecture diagram house style

Copy these style strings exactly. `references/template.drawio` uses every one of them, so take cells from it. Its layout is only one example of the linear-path pattern, so don't copy it; pick a layout pattern below.

## File

- `<mxfile host="Electron">` with a single `<diagram>` and uncompressed `<mxGraphModel>` XML.
- Root cells: `<mxCell id="0"/>` and `<mxCell id="1" parent="0"/>`. Everything else has `parent="1"` or a container's id.
- Use readable ids (`alb`, `gVpc`, `E1`), not generated ones. Name edges by leg: `E*` for the main flow, `S*` for security controls, `O*` for observability.
- Set `pageWidth`/`pageHeight` (and `dx`/`dy`) to the drawing's extent plus about 40px of margin.
- If the XML has comments, use single-line `<!-- ... -->` only.

## Title block

| Element | Geometry | Style |
|---|---|---|
| Title | `x=40 y=20 h=34` | `text;html=1;strokeColor=none;fillColor=none;align=left;verticalAlign=middle;fontSize=20;fontStyle=1;fontColor=#232F3E;` |
| Subtitle | `x=40 y=54 h=20` | `text;html=1;strokeColor=none;fillColor=none;align=left;verticalAlign=middle;fontSize=12;fontColor=#5A6B7B;` |

The subtitle carries the source doc (or 'Design brief' if there isn't one), ticket, scope and status, separated by ` · `.

## Icons: AWS and Azure are treated the same way

Draw every cloud component with its **official icon** and put its label underneath. Never use a plain coloured box for a component that has an official AWS or Azure icon. Look icons up with `scripts/validate_drawio.py --find <term>`; never guess a name. For AWS it also prints the official fill colour. `references/icons.md` has a short baseline and the known traps.

**AWS:** 78×78, AWS4 resource icon, using the fill colour that `--find` prints (the service family's colour). Prefer the `[service]` icon for a service. `[resource]` icons (flow logs, hosted zone, ECS task, STS) are fine for a specific resource, drawn as the same 78×78 tile.

```
sketch=0;outlineConnect=0;fontColor=#232F3E;gradientColor=none;fillColor=<family>;strokeColor=none;dashed=0;verticalLabelPosition=bottom;verticalAlign=top;align=center;html=1;fontSize=11;aspect=fixed;shape=mxgraph.aws4.resourceIcon;resIcon=mxgraph.aws4.<name>;
```

| Family | Fill | Examples |
|---|---|---|
| Compute | `#ED7100` | Lambda, Fargate, ECS, EC2 |
| App integration / management | `#E7157B` | EventBridge, SQS, SNS, Step Functions, CloudWatch, CloudWatch Logs, Config |
| Database | `#C925D1` | DynamoDB, RDS, Aurora |
| Storage | `#7AA116` | S3 |
| Security / identity | `#DD344C` | IAM, Secrets Manager, Network Firewall, ACM, Private CA |
| Networking / analytics | `#8C4FFF` | VPC Lattice, ALB/NLB, Cloud WAN, TGW, Direct Connect, Route 53, VPC endpoints, flow logs, Kinesis, Athena |

Observability resources use their own family's colour (CloudWatch Logs pink, flow logs purple). Grey is only for observability edges.

**Azure:** the official Microsoft Azure architecture icons that ship with draw.io (`img/lib/azure2/...`). Keep the aspect ratio and scale so the **longest side is 64**; `--find` prints the right width and height. These SVGs come in their official colours, so don't set fillColor on them.

```
image;aspect=fixed;html=1;points=[];align=center;verticalLabelPosition=bottom;verticalAlign=top;fontSize=11;fontColor=#232F3E;image=img/lib/azure2/<category>/<Name>.svg;
```

Labels are one or two short lines (`Internal ALB<br>one per env`). Detail goes in a separate note text cell, not in the icon label:

```
text;html=1;whiteSpace=wrap;strokeColor=none;fillColor=none;align=left;verticalAlign=top;fontSize=10;fontColor=#5A6B7B;
```

## Zones (accounts, VPCs, subscriptions, VNets, clusters)

**AWS groups:** dashed teal `#00A4A6`, label top-left, `grIcon` chosen by level (`group_account`, `group_region`, `group_vpc`, `group_subnet`, `group_security_group`, `group_availability_zone`):

```
sketch=0;outlineConnect=0;gradientColor=none;html=1;whiteSpace=wrap;fontSize=12;fontStyle=1;container=1;pointerEvents=0;collapsible=0;recursiveResize=0;shape=mxgraph.aws4.group;grIcon=mxgraph.aws4.group_vpc;strokeColor=#00A4A6;fillColor=none;verticalAlign=top;align=left;spacingLeft=30;fontColor=#00A4A6;dashed=1;
```

Use `spacingLeft=34` on a nested group (e.g. a VPC inside an account).

**AWS-managed services** (the service APIs behind endpoints, or S3 and STS as AWS sees them) go in a `group_aws_cloud` zone outside every VPC:

```
sketch=0;outlineConnect=0;gradientColor=none;html=1;whiteSpace=wrap;fontSize=12;fontStyle=1;container=1;pointerEvents=0;collapsible=0;recursiveResize=0;shape=mxgraph.aws4.group;grIcon=mxgraph.aws4.group_aws_cloud;strokeColor=#232F3E;fillColor=none;verticalAlign=top;align=left;spacingLeft=30;fontColor=#232F3E;dashed=1;
```

**Security groups** are controls, not zones. Draw them as a red callout on the resource they protect. Use a `group_security_group` zone only when the diagram is about which resources share a group.

**Shared / logical network zones** (service networks, the cross-cloud transport, a "network under test"): dashed purple rounded box. Not a container; its contents use absolute coordinates.

```
rounded=1;arcSize=2;whiteSpace=wrap;html=1;fillColor=none;strokeColor=#8C4FFF;dashed=1;verticalAlign=top;align=left;spacingLeft=14;spacingTop=8;fontSize=12;fontStyle=1;fontColor=#8C4FFF;
```

**Azure zones:** the Azure counterpart to the AWS group. A dashed Azure-blue container with the matching official icon as a small child cell in its top-left corner, the way `grIcon` works for AWS:

```
rounded=1;arcSize=2;whiteSpace=wrap;html=1;fillColor=none;strokeColor=#0078D4;dashed=1;verticalAlign=top;align=left;spacingLeft=30;spacingTop=6;fontSize=12;fontStyle=1;fontColor=#0078D4;container=1;collapsible=0;recursiveResize=0;
```

Add the corner icon as a child at `x=8 y=6`, with a height of about 20:

```
image;aspect=fixed;html=1;points=[];align=center;image=img/lib/azure2/<category>/<Name>.svg;
```

| Azure zone | Corner icon | Size | `spacingLeft` |
|---|---|---|---|
| Subscription | `general/Subscriptions.svg` | 13×20 | 30 |
| Resource group | `general/Resource_Groups.svg` | 21×20 | 32 |
| VNet | `networking/Virtual_Networks.svg` | 33×20 | 44 |
| Subnet | `networking/Subnet.svg` | 33×20 | 44 |
| AKS cluster | `containers/Kubernetes_Services.svg` | 20×18 | 32 (`fontSize=11`) |

- **Subnets are dotted.** Add `dashPattern=1 3;fontSize=11;` to subnet zones. The VNet and subnet icons look almost identical, so the dot pattern tells the two levels apart.
- **The Subscription icon is a yellow key**, like Key Vault. It's the official icon, so keep it; the zone label makes the difference clear.
- **PaaS behind a private endpoint:** put the Private Endpoint icon in its subnet. Put the service (Service Bus, Key Vault, Storage) outside the VNet, in the subscription that owns it. If the owner isn't known, place it free-standing and note it as TBD. The same applies to AWS services behind interface endpoints, which go in the AWS-managed services zone.

**Nesting (AWS and Azure):** place a child zone 15px in from its parent's sides and 45px down from its top, so the parent's title stays clear. Size every zone to hold its icons' labels too: about 14px per label line below the icon, plus 15px of padding. The validator warns when a label spills over a zone border.

## Things with no official cloud icon

**Vendors and third-party platforms:** a rounded box in the brand colour with white bold text:

```
rounded=1;whiteSpace=wrap;html=1;fillColor=<brand>;strokeColor=none;fontColor=#FFFFFF;fontSize=11;fontStyle=1;verticalAlign=middle;align=center;
```

| Vendor | Fill |
|---|---|
| Datadog | `#632CA6` |
| Slack | `#4A154B` |
| PagerDuty | `#06AC38` |
| Equinix | `#ED1C24` |
| Cloudflare | `#F38020` |
| Okta | `#007DC1` |
| GitHub | `#24292F` |

Typical size is 120×50, or 140×50 for longer names.

**Generic components** (our own services, Envoy, an OTEL pipeline, a CLI): a neutral grey box. Put it inside the zone it runs in, so its platform is still identified by an official icon.

```
rounded=1;whiteSpace=wrap;html=1;fillColor=#EEEEEE;strokeColor=#879196;fontColor=#232F3E;fontSize=11;verticalAlign=middle;align=center;
```

**Callouts on a component** (an open decision, an auth policy) use a tinted box in the colour of the leg they belong to. For example, security red:

```
rounded=1;whiteSpace=wrap;html=1;fillColor=#FCEBEC;strokeColor=#DD344C;fontColor=#232F3E;fontSize=10;verticalAlign=middle;align=center;
```

Networking purple: `fillColor=#F3ECFF;strokeColor=#8C4FFF;fontColor=#4B2E83;`.

## Edges

```
edgeStyle=orthogonalEdgeStyle;rounded=1;html=1;fontSize=10;endArrow=classic;strokeWidth=2;labelBackgroundColor=#FFFFFF;strokeColor=<leg>;fontColor=<leg>;exitX=1;exitY=0.5;exitDx=0;exitDy=0;entryX=0;entryY=0.5;entryDx=0;entryDy=0;
```

- **Colour-code by flow leg**, and use the same colours in the legend. Assign colours in this order: blue `#2D74B5`, green `#1F9B54`, orange `#C15A1B`, purple `#6A4CAF`, red `#DD344C`, grey `#5A6B7B`. Red is kept for security controls, and grey for logs and observability.
- Add `dashed=1` for secondary flows: security controls, logs, observability and associations. Add `startArrow=classic` for two-way relationships such as "inspected".
- Always set `source` and `target`, so edges stay attached when someone moves a shape.
- Pin `exitX/exitY/entryX/entryY` so the routing is deterministic. Leave a shape from the side that keeps clear of its own label. A bottom exit crosses the label underneath, so use `exitX=1;exitY=0.85` instead.
- Keep edge labels to one to three words. If the edge below an icon needs a label, move that icon's label above it (`verticalLabelPosition=top;verticalAlign=bottom`).
- **Edges may attach to a zone** when the relationship belongs to the zone, not to one resource inside it: a VPC attachment, VNet peering, a VNet's DNS setting, or "to all the AWS service APIs".
- **Association edges** (DNS zone links, attachments, peering) are dashed and take the colour of the leg they enable.
- **Waypoints** use absolute coordinates. Put the first waypoint level with the exit point (same `y` for a side exit), or the edge runs along the container border first:

```xml
<mxGeometry relative="1" as="geometry"><Array as="points"><mxPoint x="560" y="301"/></Array></mxGeometry>
```

- **Moving a label along its edge:** set `x` on the edge geometry, from `-1` (source end) through `0` (middle) to `1` (target end). Add `<mxPoint as="offset" x="0" y="-10"/>` inside it to nudge the label off the line. Use this to keep labels off zone borders in tight gaps:

```xml
<mxGeometry x="-0.4" relative="1" as="geometry"><mxPoint as="offset" x="0" y="-10"/></mxGeometry>
```

- **Drawing order:** edges later in the XML draw on top. When two edges share a segment, put the labelled one later so the other doesn't strike through its label.
- **Crossings:** one clean crossing is fine when a single hub resource links to every spoke, and better than a long detour. Never route through an icon or a label.

## Bottom panels

| Panel | Style |
|---|---|
| Legend (full width, always) | `text;html=1;whiteSpace=wrap;rounded=1;fillColor=#F7F8F8;strokeColor=#B4BCC0;align=left;verticalAlign=top;spacingLeft=14;spacingTop=12;fontSize=12;fontColor=#232F3E;` |
| Note / open decisions (optional) | `text;html=1;whiteSpace=wrap;rounded=1;fillColor=#F0F7F0;strokeColor=#4E9A4E;align=left;verticalAlign=top;spacingLeft=12;spacingTop=8;fontSize=11;fontColor=#232F3E;` |
| Out of scope (optional) | `text;html=1;whiteSpace=wrap;rounded=1;fillColor=#F5F5F5;strokeColor=#B4BCC0;align=left;verticalAlign=top;spacingLeft=10;spacingTop=6;fontSize=10;fontColor=#879196;` |

The legend's first line is `<b>Flow:</b>`, then one `<font color="<leg>">■ ① leg name — hop → hop</font>` per leg, separated by `&nbsp;&nbsp;&nbsp;`. Then `<br><br><b>How it works:</b>` and one paragraph that walks the main flow, putting each component in `<b>bold</b>` the first time. Measured figures and the rollout order go at the end of the paragraph. The ticket is already in the subtitle.

## Layout patterns

Pick the pattern that fits the design. Combine them when the design calls for it, e.g. hub and spoke where each spoke is a linear path. Draw only the clouds and vendors that are actually in the design. An AWS-only diagram has no Azure zone, and the reverse.

| Pattern | Use for | Shape |
|---|---|---|
| **Linear path** | A request path from one hop to the next, including cross-cloud paths (what the template shows) | Left to right, one column per zone, main-flow icon centres on one horizontal line. Controls sit above or below the hop they act on; observability goes below. |
| **Hub and spoke** | Shared services, multi-account networking, central endpoints or firewalls, hub VNets | Hub zone in the middle or on one side. Spokes are stacked on the other side(s), each with the same internal layout. Draw the spokes the source names, up to 3 representative ones. Add a `… ×N` note only when the source says there are more. The main axis runs through the hub, and each leg keeps its colour across every spoke. |
| **Event pipeline** | EventBridge / SQS / Lambda / Step Functions chains, notifications, data pipelines | Stages left to right. Fan-out branches stack vertically from one source. Retries and dead-letter paths go below the main line; external notification vendors go at the far right. |
| **Top-to-bottom layers** | Tiered request/response systems (client → edge → app → data) and anything taller than it is wide | Rows, not columns. Zones span the full width and the main flow runs down one vertical line. Observability goes on the right, and the legend still sits at the bottom. |
| **Nested zones** | Single-cloud deep dives: account → VPC → subnet, or subscription → VNet → subnet → AKS | Containers nest at most 3–4 levels deep. Each component sits in the innermost zone that owns it. Edges cross zone boundaries through a side, not a corner. |

For a **diagram set**, give each diagram one view (overview, a detailed view of each flow, the control plane). Keep the same leg colours and the same component names across the set. The overview shows only the zones and the main legs.

## Layout rules (every pattern)

- Align icon centres along the pattern's main axis. An icon's centre is `y + height/2` (or `x + width/2` for a vertical flow), and a 50-high box sits at `centre - 25`.
- Leave 40–50px between zones and at least 120px between icon centres along the flow, so labels and edge labels fit. A vertical flow needs at least 130px, because the label sits below the icon.
- Connect controls (firewalls, auth policy, CA) to the hop they act on with red dashed edges.
- Put the note and out-of-scope panels after the flow, and the full-width legend at the very bottom.
- Coordinates inside a container (`container=1`) are relative to that container. When you nest, set the outer container's position first and work inwards.
