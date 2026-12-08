import {
  providerRecord,
  type NativeProviderQuestion,
  type NativeProviderAnswer,
} from './native-provider-prompt.ts';

interface FormField {
  path: string[];
  type: string;
  choices?: (string | boolean | number)[];
  required: boolean;
  description?: string;
}

export function parseMcpForm(raw: unknown) {
  const fields: FormField[] = [];
  function visit(rawNode: unknown, path: string[], required: boolean): void {
    const node = providerRecord(rawNode);
    const allowed = [
      'type',
      'title',
      'description',
      '$schema',
      'properties',
      'required',
      'additionalProperties',
      'enum',
    ];
    if (
      path.length > 8 ||
      fields.length >= 32 ||
      Object.keys(node).some(k => !allowed.includes(k))
    )
      throw Error('此 MCP 表单含暂不支持的约束，请取消后让工具重新申请。');
    if (node.type === 'object') {
      const properties = providerRecord(node.properties);
      if (
        node.properties !== properties ||
        node.enum !== undefined ||
        (node.additionalProperties !== undefined &&
          typeof node.additionalProperties !== 'boolean')
      )
        throw Error('Unsupported object schema');
      const keys = node.required ?? [];
      if (
        !Array.isArray(keys) ||
        keys.some(k => typeof k !== 'string' || !Object.hasOwn(properties, k))
      )
        throw Error('Invalid required fields');
      if (path.length && (!required || !Object.keys(properties).length))
        throw Error('此 MCP 表单包含暂不支持的可选或空嵌套对象。');
      for (const [key, value] of Object.entries(properties)) {
        if (!key || Object.hasOwn(Object.prototype, key) || key === 'prototype')
          throw Error('Unsupported field name');
        visit(value, [...path, key], keys.includes(key));
      }
      return;
    }
    const type = String(node.type);
    if (
      !path.length ||
      !['string', 'boolean', 'number', 'integer'].includes(type)
    )
      throw Error('Unsupported field type');
    const choices =
      node.enum ?? (type === 'boolean' ? [true, false] : undefined);
    if (
      choices !== undefined &&
      (!Array.isArray(choices) ||
        !choices.length ||
        choices.some(
          v =>
            typeof v !== (type === 'integer' ? 'number' : type) ||
            (type === 'integer' && !Number.isSafeInteger(v)),
        ))
    )
      throw Error('Unsupported enumeration');
    fields.push({
      path,
      type,
      choices,
      required,
      description:
        typeof node.description === 'string' ? node.description : undefined,
    });
  }
  visit(raw, [], true);
  const questions: NativeProviderQuestion[] = fields.map(f => ({
    question: f.path.join(' / ') + (f.required ? ' *' : ''),
    header: f.description,
    multiSelect: false,
    allowsOther: !f.choices,
    options: f.choices?.map(v => ({label: String(v)})) ?? [],
    inputType: ['number', 'integer'].includes(f.type) ? 'number' : 'text',
    required: f.required,
  }));
  return {
    questions,
    content(
      answers: Extract<NativeProviderAnswer, {action: 'answer'}>['answers'],
    ) {
      if (answers.length !== fields.length) throw Error('表单字段数量不匹配');
      const out: Record<string, unknown> = {};
      fields.forEach((f, i) => {
        const answer = answers[i]!;
        if (
          answer.selected.length > 1 ||
          (f.choices
            ? answer.other ||
              answer.selected.some(
                i => !Number.isInteger(i) || i < 0 || i >= f.choices!.length,
              )
            : answer.selected.length)
        )
          throw Error('请选择表单中列出的选项');
        let parent = out;
        for (const key of f.path.slice(0, -1))
          parent = (parent[key] ??= {}) as Record<string, unknown>;
        let value: unknown = f.choices
          ? f.choices[answer.selected[0]!]
          : answer.other;
        if (value === undefined || value === '') {
          if (f.required) throw Error('请填写 ' + f.path.join(' / '));
          return;
        }
        if (!f.choices && f.type !== 'string') {
          if (
            !String(value).trim() ||
            !Number.isFinite(Number(value)) ||
            (f.type === 'integer' && !Number.isSafeInteger(Number(value)))
          )
            throw Error('请输入有效数字 ' + f.path.join(' / '));
          value = Number(value);
        }
        parent[f.path.at(-1)!] = value;
      });
      return out;
    },
  };
}
