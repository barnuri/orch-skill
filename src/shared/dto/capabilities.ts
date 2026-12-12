import { ZodDto, ZodField, ZodObject } from "@barnuri/zod-decorators";
import { z } from "zod";

@ZodObject({ description: "Optional dashboard sections this host shows. The server decides, never the browser." })
export class CapabilitiesDto extends ZodDto {
  @ZodField(z.boolean(), { description: "True when the Sandbox section (Sandbox, Tasks, Chat) is shown: agent-sandbox is installed here and the host belongs to its owner." })
  sandbox!: boolean;

  @ZodField(z.boolean(), { description: "True when this host belongs to the agent-sandbox owner, so the Sandbox overview shows the Install card (even before agent-sandbox is installed)." })
  sandboxInstall!: boolean;
}
