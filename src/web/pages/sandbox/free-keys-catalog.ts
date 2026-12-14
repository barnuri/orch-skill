import type { FreeKeyProviderId } from "../../../shared/free-key-providers";
import cerebras from "./free-logos/cerebras.png";
import cloudflare from "./free-logos/cloudflare.png";
import gemini from "./free-logos/gemini.svg";
import groq from "./free-logos/groq.png";
import kilo from "./free-logos/kilo.png";
import mistral from "./free-logos/mistral.png";
import openrouter from "./free-logos/openrouter.png";
import zen from "./free-logos/zen.svg";
import zai from "./free-logos/zai.svg";
import nvidia from "./free-logos/nvidia.svg";
import cohere from "./free-logos/cohere.svg";

export interface FreeKeyGuide {
  readonly logo: string;
  /** Where the owner creates the key. */
  readonly keyUrl: string;
  /** "yes", "no" or "check on the site". */
  readonly card: string;
  readonly phone: string;
  readonly limits: string;
  readonly steps: readonly string[];
}

/** What the owner needs to get a key. A fact the page cannot promise says "check on the site". */
export const FREE_KEY_GUIDES: Readonly<Record<FreeKeyProviderId, FreeKeyGuide>> = {
  groq: {
    logo: groq,
    keyUrl: "https://console.groq.com/keys",
    card: "no",
    phone: "no",
    limits: "Free plan with per-model limits, for example about 30 requests a minute (check on the site).",
    steps: ["Sign up at console.groq.com with Google, GitHub or email.", "Open API Keys and choose Create API Key.", "Copy the key (it starts with gsk_) and paste it here."],
  },
  gemini: {
    logo: gemini,
    keyUrl: "https://aistudio.google.com/apikey",
    card: "no",
    phone: "check on the site",
    limits: "Free tier with per-model limits per minute and per day, large context (check on the site). Google may train on free-tier prompts, so private repositories never use it.",
    steps: ["Sign in at aistudio.google.com/apikey with a Google account.", "Choose Create API key (a new or an existing Google Cloud project).", "Copy the key (it starts with AIza) and paste it here. You can add several keys."],
  },
  cloudflare: {
    logo: cloudflare,
    keyUrl: "https://dash.cloudflare.com/profile/api-tokens",
    card: "no",
    phone: "no",
    limits: "10,000 neurons a day on the free plan (check on the site).",
    steps: [
      "Sign up at dash.cloudflare.com. The free plan is enough.",
      "Copy your Account ID from the right column of the account home or Workers page.",
      "Open My Profile, API Tokens, Create Token and use the Workers AI template. Copy the token.",
      "Paste the token and the Account ID here.",
    ],
  },
  zen: {
    logo: zen,
    keyUrl: "https://opencode.ai/auth",
    card: "check on the site",
    phone: "no",
    limits: "A few models are free. The paid ones bill your balance (check on the site).",
    steps: ["Sign in at opencode.ai/auth with GitHub or Google.", "Open your workspace and choose API Keys, then create a key.", "Zen may ask for a payment method before it serves requests (check on the site).", "Paste the key here."],
  },
  cerebras: {
    logo: cerebras,
    keyUrl: "https://cloud.cerebras.ai/platform/",
    card: "check on the site",
    phone: "check on the site",
    limits: "Its permanent free tier may have ended and become a one-time trial credit. Check on the site.",
    steps: ["Sign up at cloud.cerebras.ai.", "Open API Keys in the platform menu and create a key.", "Paste the key here."],
  },
  mistral: {
    logo: mistral,
    keyUrl: "https://console.mistral.ai/api-keys",
    card: "no",
    phone: "yes",
    limits: "The free Experiment plan has low rate limits (check on the site). It may train on your prompts.",
    steps: ["Sign up at console.mistral.ai and choose the free Experiment plan.", "Verify your phone number when it asks.", "Open API Keys and choose Create new key.", "Paste the key here."],
  },
  openrouter: {
    logo: openrouter,
    keyUrl: "https://openrouter.ai/keys",
    card: "no",
    phone: "no",
    limits: "Only models whose id ends in :free. About 20 requests a minute and 50 a day without credits (check on the site).",
    steps: ["Sign up at openrouter.ai with Google, GitHub or email.", "Open Keys and choose Create Key.", "Paste the key here."],
  },
  kilo: {
    logo: kilo,
    keyUrl: "https://kilo.ai",
    card: "no",
    phone: "no",
    limits: "Free models only, with shared limits (check on the site).",
    steps: ["Nothing to do: the free models work without a key.", "A Kilo account is only needed for its paid models, which this sandbox never uses."],
  },
  zai: {
    logo: zai,
    keyUrl: "https://z.ai/manage-apikey/apikey-list",
    card: "no",
    phone: "check on the site",
    limits: "glm-4.7-flash and glm-4.5-flash are free, with a low concurrency limit (check on the site). Data policy: check on the site.",
    steps: ["Sign up at z.ai.", "Open API Keys and create a key.", "Paste the key here. Only the Flash models are free."],
  },
  nvidia: {
    logo: nvidia,
    keyUrl: "https://build.nvidia.com/settings/api-keys",
    card: "no",
    phone: "yes",
    limits: "About 40 requests a minute on hosted models (check on the site). NVIDIA may use prompts to improve its models.",
    steps: ["Sign in at build.nvidia.com with an NVIDIA developer account.", "Verify your phone number when it asks.", "Open Settings, API Keys, Generate Key (it starts with nvapi-).", "Paste the key here."],
  },
  cohere: {
    logo: cohere,
    keyUrl: "https://dashboard.cohere.com/api-keys",
    card: "no",
    phone: "no",
    limits: "Trial key: about 1,000 calls a month and 20 requests a minute (check on the site). Last in the chain. May train on prompts.",
    steps: ["Sign up at dashboard.cohere.com.", "Open API Keys and copy the Trial key.", "Paste the key here."],
  },
};
