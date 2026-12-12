import {
  SUPERVISOR_PLANNING_PROMPT,
  SUPERVISOR_PLAN_SCHEMA,
  SUPERVISOR_PLAN_SCHEMA_NO_ANSWER,
} from './orchestration.constants';
import { toOpenAiStrictSchema } from '../engine/strategy/openai/openai-strict-schema.util';

describe('Supervisor persona (AC-4)', () => {
  it.each([
    ['SUPERVISOR_PLAN_SCHEMA', SUPERVISOR_PLAN_SCHEMA],
    ['SUPERVISOR_PLAN_SCHEMA_NO_ANSWER', SUPERVISOR_PLAN_SCHEMA_NO_ANSWER],
  ])('%s allows an optional persona with required role and goal', (_name, schema) => {
    const step = schema.properties.steps.items;

    expect(step.properties.persona).toBeDefined();
    expect(step.properties.persona.required).toEqual(['role', 'goal']);
    expect(Object.keys(step.properties.persona.properties)).toEqual([
      'role',
      'goal',
      'constraints',
      'tone',
      'outputFormat',
    ]);
    // Persona là tuỳ chọn trên step: thiếu persona không được làm plan bị từ chối.
    expect(step.required).toEqual(['agent', 'task', 'mustExecute']);
  });

  it('stays valid for OpenAI strict mode: optional persona fields become nullable', () => {
    const strict = toOpenAiStrictSchema(SUPERVISOR_PLAN_SCHEMA) as any;
    const step = strict.properties.steps.items;

    expect(step.properties.persona.type).toEqual(['object', 'null']);
    expect(step.required).toContain('persona');
    expect(step.properties.persona.additionalProperties).toBe(false);
    expect(step.properties.persona.properties.tone.type).toEqual([
      'string',
      'null',
    ]);
    expect(step.properties.persona.properties.role.type).toBe('string');
  });

  it('the planning prompt always instructs the Supervisor to attach a persona', () => {
    expect(SUPERVISOR_PLANNING_PROMPT).toContain('"persona"');
    expect(SUPERVISOR_PLANNING_PROMPT).toContain('"role"');
    expect(SUPERVISOR_PLANNING_PROMPT).toContain('"goal"');
  });

  it('the planning prompt states that a persona never changes tools or permissions', () => {
    expect(SUPERVISOR_PLANNING_PROMPT).toContain(
      'KHÔNG thay đổi và KHÔNG mở rộng công cụ hay quyền',
    );
  });
});

describe('Supervisor plan rationale', () => {
  it.each([
    ['SUPERVISOR_PLAN_SCHEMA', SUPERVISOR_PLAN_SCHEMA],
    ['SUPERVISOR_PLAN_SCHEMA_NO_ANSWER', SUPERVISOR_PLAN_SCHEMA_NO_ANSWER],
  ])(
    '%s requires a string rationale placed before action and steps',
    (_name, schema) => {
      const keys = Object.keys(schema.properties);

      expect(schema.properties.rationale).toBeDefined();
      expect(schema.properties.rationale.type).toBe('string');
      expect(schema.required).toEqual(['rationale', 'action']);
      expect(keys.indexOf('rationale')).toBe(0);
      expect(keys.indexOf('action')).toBeGreaterThan(keys.indexOf('rationale'));
      expect(keys.indexOf('steps')).toBeGreaterThan(keys.indexOf('rationale'));
    },
  );

  it('keeps rationale non-nullable string under OpenAI strict mode', () => {
    const strict = toOpenAiStrictSchema(SUPERVISOR_PLAN_SCHEMA) as {
      required: string[];
      properties: { rationale: { type: unknown } };
    };

    expect(strict.required).toContain('rationale');
    expect(strict.properties.rationale.type).toBe('string');
  });
});

describe('Supervisor llm_prompt elicitation schema (AC-8)', () => {
  it.each([
    ['SUPERVISOR_PLAN_SCHEMA', SUPERVISOR_PLAN_SCHEMA],
    ['SUPERVISOR_PLAN_SCHEMA_NO_ANSWER', SUPERVISOR_PLAN_SCHEMA_NO_ANSWER],
  ])('%s includes action="elicit" and optional elicitation spec', (_name, schema) => {
    expect(schema.properties.action.enum).toContain('elicit');
    expect(schema.properties.elicitation).toBeDefined();
    expect(schema.properties.elicitation.required).toEqual(['message', 'fields']);
    expect(schema.properties.elicitation.properties.fields.items.required).toEqual([
      'name',
      'label',
      'type',
      'required',
    ]);
  });

  it('TC-01: keeps Supervisor elicitation schema valid under OpenAI strict mode', () => {
    const strict = toOpenAiStrictSchema(SUPERVISOR_PLAN_SCHEMA) as {
      required: string[];
      properties: {
        elicitation: {
          type: string[];
          additionalProperties: boolean;
          required: string[];
          properties: {
            fields: {
              items: {
                additionalProperties: boolean;
                required: string[];
                properties: {
                  required: { type: string };
                  description: { type: string[] };
                  enumValues: { type: string[] };
                };
              };
            };
          };
        };
      };
    };

    const elicit = strict.properties.elicitation;
    const item = elicit.properties.fields.items;
    expect(strict.required).toContain('elicitation');
    expect(elicit.type).toEqual(['object', 'null']);
    expect(elicit.additionalProperties).toBe(false);
    expect(elicit.required).toEqual(['message', 'fields']);
    expect(item.additionalProperties).toBe(false);
    expect(item.required).toEqual([
      'name',
      'label',
      'type',
      'required',
      'description',
      'enumValues',
    ]);
    expect(item.properties.required.type).toBe('boolean');
    expect(item.properties.description.type).toEqual(['string', 'null']);
    expect(item.properties.enumValues.type).toEqual(['array', 'null']);
  });
});
