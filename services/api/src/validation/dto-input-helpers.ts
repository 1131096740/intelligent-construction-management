import {
  registerDecorator,
  type ValidationOptions
} from "class-validator";

/**
 * 递归剔除对象中值为 `undefined` 的属性。
 * TypeScript `target: ES2022` 下类字段会生成 `key: undefined`，
 * 若直接传入依赖 `Object.hasOwn(input, key)` 或 `Object.keys(input)` 的既有服务会导致行为变化。
 */
export function stripUndefinedDtoFields<T>(value: T): T {
  if (value === null || typeof value !== "object") {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => stripUndefinedDtoFields(item)) as unknown as T;
  }
  if (value instanceof Date || Buffer.isBuffer(value)) {
    return value;
  }
  const source = value as Record<string, unknown>;
  const result: Record<string, unknown> = {};
  for (const key of Object.keys(source)) {
    const entry = source[key];
    if (entry !== undefined) {
      result[key] = stripUndefinedDtoFields(entry);
    }
  }
  return result as T;
}

export function toQueryRecord(
  value: unknown
): Record<string, string | string[] | undefined> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return {};
  }
  return stripUndefinedDtoFields({ ...(value as Record<string, unknown>) }) as Record<
    string,
    string | string[] | undefined
  >;
}

export function toUnknownRecord(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return {};
  }
  return stripUndefinedDtoFields({ ...(value as Record<string, unknown>) });
}

export function IsStringOrNumber(validationOptions?: ValidationOptions) {
  return function (target: object, propertyName: string) {
    registerDecorator({
      name: "isStringOrNumber",
      target: target.constructor,
      propertyName,
      options: {
        message: "字段必须是文本或有效数字",
        ...validationOptions
      },
      validator: {
        validate(value: unknown) {
          return (
            typeof value === "string" ||
            (typeof value === "number" && Number.isFinite(value))
          );
        }
      }
    });
  };
}

export function IsStringOrBoolean(validationOptions?: ValidationOptions) {
  return function (target: object, propertyName: string) {
    registerDecorator({
      name: "isStringOrBoolean",
      target: target.constructor,
      propertyName,
      options: {
        message: "字段必须是文本或布尔值",
        ...validationOptions
      },
      validator: {
        validate(value: unknown) {
          return typeof value === "string" || typeof value === "boolean";
        }
      }
    });
  };
}

export function IsStringOrStringArray(
  maxItems = 200,
  maxItemLength = 128,
  validationOptions?: ValidationOptions
) {
  return function (target: object, propertyName: string) {
    registerDecorator({
      name: "isStringOrStringArray",
      target: target.constructor,
      propertyName,
      options: {
        message: "列表筛选项格式不正确",
        ...validationOptions
      },
      validator: {
        validate(value: unknown) {
          if (typeof value === "string") {
            return value.length <= maxItems * maxItemLength;
          }
          if (!Array.isArray(value) || value.length > maxItems) {
            return false;
          }
          return value.every(
            (item) => typeof item === "string" && item.length <= maxItemLength
          );
        }
      }
    });
  };
}

export function IsObjectOrArray(validationOptions?: ValidationOptions) {
  return function (target: object, propertyName: string) {
    registerDecorator({
      name: "isObjectOrArray",
      target: target.constructor,
      propertyName,
      options: {
        message: "字段必须是对象或数组",
        ...validationOptions
      },
      validator: {
        validate(value: unknown) {
          return typeof value === "object" && value !== null;
        }
      }
    });
  };
}
