import { z } from "zod";
import { chainMethods, queryMethods, runMethods } from "@toonflow/ffmpeg/remote";
import type { ToolPlugin } from "@toonflow/tools-scaffold/runtime";

const configSchema = z.strictObject({});
const probeSchema = z.strictObject({
  path: z.string().min(1).describe("工作区媒体文件，相对路径或工作区内的绝对路径"),
  options: z.array(z.string()).optional().describe("原生 ffprobe 探测选项，按参数数组原样传递；结果按 JSON 解析，无需设置输出格式，不能改为其他格式"),
});
const processSchema = z.strictObject({
  options: z.strictObject({
    source: z.string().optional(),
    cwd: z.string().optional(),
    niceness: z.number().optional(),
    priority: z.number().optional(),
    stdoutLines: z.number().optional(),
    timeout: z.number().optional(),
  }).optional().describe("原生 fluent 构造选项；不设置固定超时"),
  steps: z.array(z.strictObject({
    method: z.enum(chainMethods),
    args: z.array(z.json()),
    undefinedArgs: z.array(z.number().int().nonnegative()).optional().describe("需要传 undefined 的参数位置，其他参数保持原值"),
  })).default([]).describe("按 fluent-ffmpeg 顺序配置，方法及其别名沿用宿主；选项、滤镜和文件序列原样传递"),
  operation: z.strictObject({
    method: z.enum([...runMethods, ...queryMethods]),
    args: z.array(z.json()),
    undefinedArgs: z.array(z.number().int().nonnegative()).optional(),
  }).default({ method: "run", args: [] }).describe("最后执行的方法，默认 run；也可 save、screenshots、concat 或查询编码器、格式、滤镜等"),
});
const framesSchema = z.strictObject({
  path: z.string().min(1).describe("工作区视频文件，相对路径或工作区内的绝对路径"),
  times: z.array(z.number().nonnegative()).min(1).max(16).optional()
    .describe("要截取的时间点（秒），例如 [0.5, 3, 6.2]；超出时长的时间点会夹到最后一帧"),
  count: z.number().int().min(1).max(16).optional()
    .describe("未给 times 时，在整段视频内均匀截取的帧数，默认 6"),
  width: z.number().int().min(64).max(1280).optional().describe("截图宽度（像素，高度按比例），默认 640"),
  sheet: z.boolean().optional().describe("true 时把所有帧拼成一张网格图返回（省 token，适合快速总览），默认 false 逐张返回"),
  outputDir: z.string().min(1).optional().describe("截图保存目录，默认 assets/frames/<视频名>-<时间戳>"),
});

function baseName(path: string) {
  const name = path.replaceAll("\\", "/").split("/").pop() ?? "video";
  return name.replace(/\.[^.]+$/, "").replace(/[^\w\u4e00-\u9fff-]+/g, "_").slice(0, 60) || "video";
}

function formatTime(seconds: number) {
  const minutes = Math.floor(seconds / 60);
  return `${String(minutes).padStart(2, "0")}:${(seconds - minutes * 60).toFixed(2).padStart(5, "0")}`;
}

const plugin: ToolPlugin = {
  validateConfig: config => configSchema.parse(config),
  createTools(context) {
    async function execute(request: z.infer<typeof processSchema>, signal?: AbortSignal) {
      let details: unknown;
      let error: Error | undefined;
      let filenames: unknown;
      // ACT: 宿主在 Worker 中执行 JSON 调用，不在工具层重写参数、输出位置或原生执行规则。
      await context.executeFfmpeg({
        directory: context.cwd,
        requestId: crypto.randomUUID(),
        options: request.options ?? {},
        calls: request.steps,
        operation: request.operation,
      }, event => {
        if (event.event === "error") {
          const failure = event.args[0] as { message?: string };
          error = Object.assign(new Error(failure.message ?? "FFmpeg 执行失败"), failure);
        } else if (event.event === "result") details = event.args[0];
        else if (event.event === "filenames") filenames = event.args[0];
        else if (event.event === "end") details = { stdout: event.args[0], stderr: event.args[1], ...(filenames ? { filenames } : {}) };
      }, signal ?? new AbortController().signal);
      signal?.throwIfAborted();
      if (error) throw error;
      return { content: [{ type: "text" as const, text: JSON.stringify(details) }], details };
    }

    return [{
      name: "ffprobe",
      label: "查询媒体信息",
      description: "使用本机 FFprobe 读取工作区媒体的格式、时长、尺寸、帧率和音轨等信息，支持原生探测选项。",
      parameters: z.toJSONSchema(probeSchema, { io: "input", target: "draft-07" }),
      execute(_id, params, signal) {
        const { path, options } = probeSchema.parse(params);
        return execute({ steps: [{ method: "input", args: [path] }], operation: { method: "ffprobe", args: [{ options: options ?? [], json: true }] } }, signal);
      },
    }, {
      name: "ffmpeg",
      label: "处理媒体",
      description: "通过宿主 fluent-ffmpeg 处理工作区媒体。steps 原样传入链式方法及 args，支持全部宿主配置方法和别名、原始 inputOptions/outputOptions、复杂滤镜、多输入、多输出、文件序列及分片。operation 默认 run，也支持 save、screenshots、concat 和能力查询。不自动重命名输出、不限制执行时长；输出目录需已存在，文件覆盖遵循原生规则。",
      promptSnippet: "使用 ffmpeg 处理本地媒体，ffprobe 查询媒体信息；按用户要求选择输出位置。",
      promptGuidelines: [
        '截帧示例：{"steps":[{"method":"input","args":["assets/input.mp4"]},{"method":"seekInput","args":[1]},{"method":"frames","args":[1]},{"method":"output","args":["assets/frame.png"]}]}。',
        'inputOptions/outputOptions 按 fluent 原生语法传参，不额外拆分空格。含空格的元数据使用 args:["-metadata","title=a b"]，不要再嵌套数组。先用 operation={"method":"availableEncoders","args":[]} 等查询实际能力，不猜测本机编码器。',
        "除非用户要求覆盖，否则使用新文件名；所有显式路径及参数、滤镜和媒体清单中引用的文件都应位于当前工作区。",
      ],
      parameters: z.toJSONSchema(processSchema, { io: "input", target: "draft-07" }),
      executionMode: "sequential",
      execute(_id, params, signal) {
        return execute(processSchema.parse(params), signal);
      },
    }, {
      name: "videoFrames",
      label: "视频截帧查看",
      description: "从工作区视频按时间点（或均匀）截取画面，保存为 JPG 并把图片直接返回给你查看。用于检查生成视频的实际内容：人物动作、左右手、道具、站位、构图、镜头是否符合提示词，或对比两段视频的衔接。",
      promptSnippet: "需要看视频实际画面时，用 videoFrames 截帧并直接查看图片，不要只凭提示词推测。",
      promptGuidelines: [
        "检查整段内容用 count（默认 6 帧）；检查特定动作用 times 指定秒数；只想快速总览、或要看很多帧时用 sheet:true 拼成一张网格图以节省 token。",
        "对比两段视频衔接（如上一镜结尾和下一镜开头）时，分别对两段调用，上一段取接近结尾的时间点，下一段取 0 秒附近。",
        "左右手判断以画面为准：画面左侧是人物的右手（人物面向镜头时）；描述时同时说明“画面左/右”和“人物左/右手”。",
      ],
      parameters: z.toJSONSchema(framesSchema, { io: "input", target: "draft-07" }),
      executionMode: "sequential",
      async execute(_id, params, signal) {
        const request = framesSchema.parse(params);
        const width = request.width ?? 640;
        const probe = await execute({ steps: [{ method: "input", args: [request.path] }], operation: { method: "ffprobe", args: [{ options: [], json: true }] } }, signal);
        const format = (probe.details as { format?: { duration?: string | number } } | undefined)?.format;
        const duration = Number(format?.duration);
        const hasDuration = Number.isFinite(duration) && duration > 0;
        if (!request.times && !hasDuration) throw new Error("无法读取视频时长，请改用 times 指定截帧时间点");
        const count = request.count ?? 6;
        const rawTimes = request.times ?? Array.from({ length: count }, (_, index) => duration * (index + 0.5) / count);
        // 夹到最后一帧之前，避免 seek 到结尾时取不到画面。
        const times = rawTimes.map(time => Number((hasDuration ? Math.min(time, Math.max(0, duration - 0.1)) : time).toFixed(3)));
        const outputDir = (request.outputDir ?? `assets/frames/${baseName(request.path)}-${Date.now()}`).replaceAll("\\", "/").replace(/\/+$/, "");
        await context.files.mkdir(outputDir, true);

        const frames: { time: number; path: string }[] = [];
        const failures: string[] = [];
        for (const [index, time] of times.entries()) {
          signal?.throwIfAborted();
          const path = `${outputDir}/frame_${String(index + 1).padStart(3, "0")}.jpg`;
          try {
            await execute({
              steps: [
                { method: "input", args: [request.path] },
                { method: "seekInput", args: [time] },
                { method: "frames", args: [1] },
                { method: "size", args: [`${width}x?`] },
                { method: "outputOptions", args: [["-q:v", "3"]] },
                { method: "output", args: [path] },
              ],
              operation: { method: "run", args: [] },
            }, signal);
            await context.files.access(path, true);
            frames.push({ time, path });
          } catch (error) {
            signal?.throwIfAborted();
            failures.push(`${formatTime(time)}: ${(error as Error).message}`);
          }
        }
        if (!frames.length) throw new Error(`截帧全部失败：\n${failures.join("\n")}`);

        const header = `视频 ${request.path}${hasDuration ? `（时长 ${duration.toFixed(2)}s）` : ""}，截图保存在 ${outputDir}/`;
        const failureText = failures.length ? `\n以下时间点截帧失败：\n${failures.join("\n")}` : "";
        const toImage = async (path: string) => ({ type: "image" as const, data: (await context.files.readFile(path, true)).toString("base64"), mimeType: "image/jpeg" });

        if (request.sheet && frames.length > 1) {
          const columns = Math.min(frames.length, frames.length <= 4 ? 2 : frames.length <= 9 ? 3 : 4);
          const rows = Math.ceil(frames.length / columns);
          const sheetPath = `${outputDir}/sheet.jpg`;
          const contiguous = frames.every((frame, index) => frame.path.endsWith(`frame_${String(index + 1).padStart(3, "0")}.jpg`));
          if (contiguous) {
            await execute({
              steps: [
                { method: "input", args: [`${outputDir}/frame_%03d.jpg`] },
                { method: "videoFilters", args: [`tile=${columns}x${rows}:padding=4:color=white`] },
                { method: "frames", args: [1] },
                { method: "outputOptions", args: [["-q:v", "3"]] },
                { method: "output", args: [sheetPath] },
              ],
              operation: { method: "run", args: [] },
            }, signal);
            const order = frames.map((frame, index) => `#${index + 1} ${formatTime(frame.time)}`).join("，");
            const text = `${header}\n网格图 ${sheetPath}：${columns} 列 × ${rows} 行，从左到右、从上到下依次为 ${order}。${failureText}`;
            return { content: [{ type: "text" as const, text }, await toImage(sheetPath)], details: { outputDir, sheet: sheetPath, frames, failures } };
          }
        }

        const content: ({ type: "text"; text: string } | { type: "image"; data: string; mimeType: string })[] = [{ type: "text", text: `${header}${failureText}` }];
        for (const [index, frame] of frames.entries()) {
          content.push({ type: "text", text: `#${index + 1} @ ${formatTime(frame.time)}（${frame.time}s）→ ${frame.path}` });
          content.push(await toImage(frame.path));
        }
        return { content, details: { outputDir, frames, failures } };
      },
    }];
  },
};

export default plugin;
