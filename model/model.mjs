/**
 * The e2e agent model, from three environment variables, whatever provider
 * serves it:
 *
 *   E2E_MODEL_PROVIDER  vercel, openrouter, openai, anthropic, google, xai,
 *                       or openai-compatible
 *   E2E_MODEL_API_KEY   the provider's API key
 *   E2E_MODEL           the model id; optional for vercel and openrouter,
 *                       which default to the model `e2e init` configures
 *   E2E_MODEL_ENDPOINT  the base URL, for openai-compatible only
 *
 * The key is also exported under the provider's own variable
 * (AI_GATEWAY_API_KEY, OPENAI_API_KEY, ...) when that is unset, so a project
 * config that constructs its own model with that provider finds it too.
 */

import { createAnthropic } from '@ai-sdk/anthropic';
import { createGoogleGenerativeAI } from '@ai-sdk/google';
import { createOpenAI } from '@ai-sdk/openai';
import { createOpenAICompatible } from '@ai-sdk/openai-compatible';
import { createXai } from '@ai-sdk/xai';
import { createOpenRouter } from '@openrouter/ai-sdk-provider';
import { createGateway } from 'ai';

const PROVIDERS = {
  vercel: {
    env: 'AI_GATEWAY_API_KEY',
    defaultModel: 'openai/gpt-6-luna-fast',
    create: (apiKey) => createGateway({ apiKey }),
  },
  openrouter: {
    env: 'OPENROUTER_API_KEY',
    defaultModel: 'openai/gpt-6-luna-fast',
    create: (apiKey) => createOpenRouter({ apiKey }),
  },
  openai: { env: 'OPENAI_API_KEY', create: (apiKey) => createOpenAI({ apiKey }) },
  anthropic: { env: 'ANTHROPIC_API_KEY', create: (apiKey) => createAnthropic({ apiKey }) },
  google: {
    env: 'GOOGLE_GENERATIVE_AI_API_KEY',
    create: (apiKey) => createGoogleGenerativeAI({ apiKey }),
  },
  xai: { env: 'XAI_API_KEY', create: (apiKey) => createXai({ apiKey }) },
  'openai-compatible': {
    create: (apiKey, env) => {
      if (!env.E2E_MODEL_ENDPOINT)
        throw new Error('E2E_MODEL_PROVIDER=openai-compatible needs E2E_MODEL_ENDPOINT');
      return createOpenAICompatible({
        name: 'openai-compatible',
        baseURL: env.E2E_MODEL_ENDPOINT,
        apiKey,
      }).chatModel;
    },
  },
};

/** The AI SDK model the variables describe, or undefined when E2E_MODEL_PROVIDER is unset. */
export function modelFromEnv(env = process.env) {
  const name = env.E2E_MODEL_PROVIDER?.trim();
  if (!name) return undefined;
  const provider = PROVIDERS[name];
  if (!provider) {
    throw new Error(
      `unknown E2E_MODEL_PROVIDER ${name}: use one of ${Object.keys(PROVIDERS).join(', ')}`,
    );
  }
  const apiKey = env.E2E_MODEL_API_KEY || undefined;
  if (apiKey && provider.env && !env[provider.env]) env[provider.env] = apiKey;
  const id = env.E2E_MODEL?.trim() || provider.defaultModel;
  if (!id) throw new Error(`E2E_MODEL_PROVIDER=${name} needs E2E_MODEL, the model id`);
  return provider.create(apiKey, env)(id);
}
