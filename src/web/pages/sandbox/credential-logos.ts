import aider from "./free-logos/aider.svg";
import artificialAnalysis from "./free-logos/artificial-analysis.svg";
import bridgebench from "./free-logos/bridgebench.svg";
import cerebras from "./free-logos/cerebras.png";
import cline from "./free-logos/cline.svg";
import cloudflare from "./free-logos/cloudflare.png";
import cohere from "./free-logos/cohere.svg";
import cursor from "./free-logos/cursor.svg";
import devin from "./free-logos/devin.svg";
import freehand from "./free-logos/freehand.svg";
import freeinference from "./free-logos/freeinference.svg";
import gemini from "./free-logos/gemini.svg";
import github from "./free-logos/github.svg";
import grok from "./free-logos/grok.svg";
import groq from "./free-logos/groq.png";
import junie from "./free-logos/junie.svg";
import jules from "./free-logos/jules.svg";
import kilo from "./free-logos/kilo.png";
import kiro from "./free-logos/kiro.svg";
import llmHub from "./free-logos/llm-hub.svg";
import lmarena from "./free-logos/lmarena.svg";
import mistral from "./free-logos/mistral.png";
import nvidia from "./free-logos/nvidia.svg";
import openrouter from "./free-logos/openrouter.png";
import ovh from "./free-logos/ovh.svg";
import regolo from "./free-logos/regolo.svg";
import sweBench from "./free-logos/swe-bench.svg";
import zai from "./free-logos/zai.svg";
import zen from "./free-logos/zen.svg";

/** The local logo assets by the `logo` id of a catalog entry. A test requires one file for every catalog logo. */
export const CREDENTIAL_LOGOS: Readonly<Record<string, string>> = {
  aider,
  "artificial-analysis": artificialAnalysis,
  bridgebench,
  cerebras,
  cline,
  cloudflare,
  cohere,
  cursor,
  devin,
  freeinference,
  freehand,
  gemini,
  github,
  grok,
  groq,
  jules,
  junie,
  kilo,
  kiro,
  "llm-hub": llmHub,
  lmarena,
  mistral,
  nvidia,
  openrouter,
  ovh,
  regolo,
  "swe-bench": sweBench,
  zai,
  zen,
};

export function logoOf(id: string): string {
  return CREDENTIAL_LOGOS[id] ?? "";
}
