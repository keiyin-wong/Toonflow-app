import { findNodeModel, getNodeModelIdentity, type NodeMediaModel } from "@toonflow/nodes-scaffold/nodeAi";
import { z } from "@toonflow/nodes-scaffold/nodeTools";
import { groupNodeModels } from "./groupNodeModels";

export const modelQueryDescription = "默认只返回当前配置 config 与当前模型 model 的能力和 rules；换模型时先传 listModels: true 取全部模型的名称与可接受输入 accepts，再单独传 providerId 比较一家供应商各模型的时长、分辨率等，最后传 providerId 与 modelId 取该模型的完整能力和 rules，其中 mode 才是 setConfig 所需的原始值";

export const modelQuerySchema = z.strictObject({
  listModels: z.boolean().optional().describe("true 时返回全部模型的精简列表，不含 rules"),
  providerId: z.string().min(1).optional().describe("单独传入时列出该供应商的模型及主要能力"),
  modelId: z.string().min(1).optional().describe("与 providerId 同时传入，只返回该模型的完整能力和 rules"),
}).refine(args => args.modelId === undefined || args.providerId !== undefined, "传入 modelId 时必须同时提供 providerId");

// 模型目录可达上百个；仅在明确查询时返回，默认读取配置时返回 undefined。
export function queryModels(models: readonly NodeMediaModel[], args: z.output<typeof modelQuerySchema>) {
  const { providerId, modelId } = args;
  if (providerId !== undefined && modelId !== undefined) return { model: requireModel(models, { providerId, modelId }) };
  if (!args.listModels && providerId === undefined) return;
  const matches = providerId === undefined ? models : models.filter(item => item.providerId === providerId);
  if (!matches.length && providerId !== undefined) throw new Error(getProviderError(models, providerId));
  return {
    providers: groupNodeModels(matches).map(group => ({ providerId: group.id, providerLabel: group.label, models: group.models.map(model => summarizeModel(model, providerId !== undefined)) })),
  };
}

export function requireModel(models: readonly NodeMediaModel[], identity: { providerId: string; modelId: string }) {
  const model = findNodeModel(models, identity);
  if (model) return model;
  const siblings = models.filter(item => item.providerId === identity.providerId);
  if (!siblings.length) throw new Error(getProviderError(models, identity.providerId));
  throw new Error(`供应商 ${identity.providerId} 没有模型 ${identity.modelId}，可选 modelId：${siblings.map(item => getNodeModelIdentity(item).modelId).join("、")}`);
}

function getProviderError(models: readonly NodeMediaModel[], providerId: string) {
  const providers = [...new Set(models.map(item => item.providerId))];
  return `没有供应商 ${providerId}，可选 providerId：${providers.join("、") || "无"}；用 getConfig 的 listModels: true 查询模型`;
}

function summarizeModel(model: NodeMediaModel, detailed: boolean) {
  const { modelId } = getNodeModelIdentity(model);
  return {
    modelId,
    ...(model.label !== modelId && { label: model.label }),
    ...(model.mode?.length && { accepts: model.mode.map(formatMode).join("、") }),
    ...(detailed && {
      durations: model.durationResolutionMap?.map(item => `${formatDurations(item.duration)}：${item.resolution.join("/")}`),
      audio: model.audio,
      imageSizes: model.imageSizes,
      imageRatios: model.imageRatios,
    }),
  };
}

// 素材引用缩写为 image:9+video:3，减少上百个模型重复的字段名。
function formatMode(mode: string | readonly string[]) {
  return typeof mode === "string" ? mode : mode.map(item => item.replace("Reference:", ":")).join("+");
}

function formatDurations(durations: number[]) {
  if (!durations.length) return "跟随输入";
  const first = durations[0]!;
  const continuous = durations.length > 2 && durations.every((value, index) => value === first + index);
  return `${continuous ? `${first}-${durations.at(-1)}` : durations.join("/")}s`;
}
