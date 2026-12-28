/** What a visitor has to know about the stage of the opening before anything is locked. Shown only while there is something to know. */
import { capText, useStage } from '../lib/stage'
import { useProtocol } from '../adapter'
import { Go } from '../transition/nav'

export const StageTag = () => (useStage() === 'beta' ? <Go to="/docs#stages" className="stage-tag" aria-label="Beta. What that means">Beta</Go> : null)

export function StageNote() {
  const stage = useStage(), cap = capText(useProtocol())
  if (stage === null || stage === 'soon' || stage === 'locked') return null
  const [head, text] = {
    beta: ['Beta.', `Our team can still change the programs that hold the rewards.${cap ? ` One job can hold up to ${cap}.` : ''}`],
    closing: ['New jobs are closed.', 'Open jobs run to their end. Bonds and deposits go back to their owners.'],
    ended: ['The beta has ended.', 'The programs are closed. Past jobs stay here to read.'],
  }[stage]
  return <aside className="stage-note" data-stage={stage} aria-label="Stage of the opening"><p><b>{head}</b> {text} <Go to="/docs#stages" className="link">What this means</Go></p></aside>
}
