import { conditionOf, fieldErrors, Invalid } from 'escrow-sdk/encoders'
import type { FieldSpec, TemplateInfo } from '../adapter/types'

/**
 * What is wrong with the values of a form, by field key: the same rules that decide when the job is posted, so nothing comes up only then.
 * `state` is for a job whose check is a condition on an account.
 */
export function problems(fields: FieldSpec[], values: Record<string, unknown>, template: TemplateInfo | null, state = false): Record<string, string> {
  let found = fieldErrors(fields, values, template)
  if (state && !found.length) try { conditionOf(values, fields) } catch (e) { if (!(e instanceof Invalid)) throw e; found = e.fieldErrors }
  return Object.fromEntries(found.map((x) => [x.key, x.text]))
}
