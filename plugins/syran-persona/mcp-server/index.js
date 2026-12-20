#!/usr/bin/env node

/**
 * index.js
 *
 * Standard Stdio JSON-RPC 2.0 Model Context Protocol (MCP) Server for Syran.
 * Exposes strictly deterministic computation and live runtime verification tools.
 * Semantic reasoning (premise extraction, fallacy auditing, tone translation)
 * resides on the host agent.
 */

import readline from 'node:readline';
import {
  getServerStatus,
  evaluateProbability,
  evaluateArchitecturalTradeoffs
} from './logic-service.js';

const TOOLS = [
  {
    name: 'syran_get_status',
    description: 'Returns live MCP server liveness, installed version, active registered tools, and deterministic filesystem checks for plugin.json and rules/AGENTS.md hook budget.',
    inputSchema: {
      type: 'object',
      properties: {}
    }
  },
  {
    name: 'syran_evaluate_probability',
    description: 'Strict zero-default Bayesian posterior probability and expected-value evaluator. Requires explicit label, weight, risk, prior (summing to 1.0), and provenance (measured, estimated, or mixed) for every hypothesis.',
    inputSchema: {
      type: 'object',
      properties: {
        hypotheses: {
          type: 'array',
          description: 'List of competing hypotheses or courses of action to evaluate.',
          minItems: 1,
          items: {
            type: 'object',
            properties: {
              label: { type: 'string', description: 'Unique non-empty name or description of the hypothesis.' },
              weight: { type: 'number', minimum: 0, description: 'Explicit finite empirical weight or likelihood factor (>= 0).' },
              risk: { type: 'number', minimum: 0, maximum: 1, description: 'Explicit finite risk factor between 0.0 and 1.0.' },
              prior: { type: 'number', minimum: 0, maximum: 1, description: 'Explicit prior probability between 0.0 and 1.0; all priors must sum to 1.0.' },
              provenance: {
                type: 'string',
                enum: ['measured', 'estimated', 'mixed'],
                description: 'Provenance of this hypothesis inputs (required here or via top-level provenance).'
              }
            },
            required: ['label', 'weight', 'risk', 'prior']
          }
        },
        provenance: {
          type: 'string',
          enum: ['measured', 'estimated', 'mixed'],
          description: 'Optional top-level provenance fallback applied to hypotheses without an explicit per-hypothesis provenance.'
        }
      },
      required: ['hypotheses']
    }
  },
  {
    name: 'syran_evaluate_tradeoffs',
    description: 'Strict zero-default First-Principles Architectural Trade-Off Matrix. Computes normalized multi-attribute utility (MAUT), Pareto dominance, provenance accounting, and exact closed-form break-even weight sensitivity. Requires explicit criteria (name, weight, direction), complete numeric scores, and explicit measured/estimated provenance.',
    inputSchema: {
      type: 'object',
      properties: {
        options: {
          type: 'array',
          minItems: 2,
          description: 'Array of at least two candidate architectural options with unique names and complete criterion scores.',
          items: {
            type: 'object',
            properties: {
              name: { type: 'string', description: 'Unique non-empty name of the architectural candidate.' },
              description: { type: 'string', description: 'Optional description of the candidate architecture.' },
              scores: {
                type: 'object',
                description: 'Key-value map containing a finite numeric score for every declared criterion.'
              },
              scoreProvenance: {
                type: 'object',
                description: 'Optional map of criterion name to "measured" or "estimated" (overrides criterion-level provenance).'
              }
            },
            required: ['name', 'scores']
          }
        },
        criteria: {
          type: 'array',
          minItems: 1,
          description: 'Required explicit evaluation criteria with unique names, non-negative weights (total sum > 0), and optimization directions.',
          items: {
            type: 'object',
            properties: {
              name: { type: 'string', description: 'Unique criterion identifier matching option score keys.' },
              weight: { type: 'number', minimum: 0, description: 'Explicit non-negative relative weight (0 disables criterion).' },
              direction: {
                type: 'string',
                enum: ['maximize', 'minimize'],
                description: 'Explicit optimization direction ("maximize" or "minimize").'
              },
              provenance: {
                type: 'string',
                enum: ['measured', 'estimated'],
                description: 'Optional criterion-level provenance applied when option scoreProvenance omits this criterion.'
              },
              description: { type: 'string', description: 'Optional criterion description.' }
            },
            required: ['name', 'weight', 'direction']
          }
        }
      },
      required: ['options', 'criteria']
    }
  }
];

const ACTIVE_TOOL_NAMES = TOOLS.map((t) => t.name);
const SUPPORTED_PROTOCOL_VERSIONS = ['2025-06-18', '2025-03-26', '2024-11-05'];

function sendJsonRpc(response) {
  const json = JSON.stringify(response);
  process.stdout.write(json + '\n');
}

function handleRequest(message) {
  if (!message || typeof message !== 'object') {
    return;
  }

  const { id, method, params } = message;

  // Suppress notifications without id or notifications/* methods
  if (id === undefined || id === null || (typeof method === 'string' && method.startsWith('notifications/'))) {
    return;
  }

  switch (method) {
    case 'initialize': {
      const requestedVersion = params?.protocolVersion;
      const protocolVersion = SUPPORTED_PROTOCOL_VERSIONS.includes(requestedVersion)
        ? requestedVersion
        : '2024-11-05';
      const serverStatus = getServerStatus(ACTIVE_TOOL_NAMES);
      sendJsonRpc({
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion,
          capabilities: {
            tools: {}
          },
          serverInfo: {
            name: 'syran-logic',
            version: serverStatus.version || '0.0.0'
          }
        }
      });
      break;
    }

    case 'ping':
      sendJsonRpc({
        jsonrpc: '2.0',
        id,
        result: {}
      });
      break;

    case 'tools/list':
      sendJsonRpc({
        jsonrpc: '2.0',
        id,
        result: {
          tools: TOOLS
        }
      });
      break;

    case 'tools/call': {
      const toolName = params?.name;
      const args = (params?.arguments && typeof params.arguments === 'object' && !Array.isArray(params.arguments))
        ? params.arguments
        : {};

      try {
        let resultData = null;

        switch (toolName) {
          case 'syran_get_status': {
            resultData = getServerStatus(ACTIVE_TOOL_NAMES);
            break;
          }

          case 'syran_evaluate_probability': {
            resultData = evaluateProbability(args.hypotheses, args.provenance);
            break;
          }

          case 'syran_evaluate_tradeoffs': {
            resultData = evaluateArchitecturalTradeoffs(args.options, args.criteria);
            break;
          }

          default:
            sendJsonRpc({
              jsonrpc: '2.0',
              id,
              error: {
                code: -32601,
                message: `Method '${toolName}' not found.`
              }
            });
            return;
        }

        const isToolError = Boolean(resultData && (resultData.status === 'error' || resultData.error || resultData.ok === false));
        sendJsonRpc({
          jsonrpc: '2.0',
          id,
          result: {
            content: [
              {
                type: 'text',
                text: JSON.stringify(resultData, null, 2)
              }
            ],
            ...(isToolError ? { isError: true } : {})
          }
        });
      } catch (err) {
        sendJsonRpc({
          jsonrpc: '2.0',
          id,
          result: {
            content: [
              {
                type: 'text',
                text: `Error executing tool '${toolName}': ${err.message}`
              }
            ],
            isError: true
          }
        });
      }
      break;
    }

    default:
      sendJsonRpc({
        jsonrpc: '2.0',
        id,
        error: {
          code: -32601,
          message: `Method '${method}' not found.`
        }
      });
      break;
  }
}

const rl = readline.createInterface({
  input: process.stdin,
  output: process.stdout,
  terminal: false
});

rl.on('line', (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  try {
    const parsed = JSON.parse(trimmed);
    handleRequest(parsed);
  } catch {
    sendJsonRpc({
      jsonrpc: '2.0',
      id: null,
      error: {
        code: -32700,
        message: 'Parse error: Invalid JSON'
      }
    });
  }
});

process.on('SIGINT', () => process.exit(0));
process.on('SIGTERM', () => process.exit(0));
