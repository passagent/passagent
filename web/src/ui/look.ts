/** Colours of the job types we have drawn. A type that is not here gets the neutral tile, so a new entry in the registry needs no change. */
const LOOK: Record<string, { ground: string; ink: 'dark' | 'light' }> = {
  'formula.fit': { ground: '#a9c6d3', ink: 'dark' }, 'text.localize': { ground: '#f4efe6', ink: 'dark' }, 'ledger.reconcile': { ground: '#3a2530', ink: 'light' }, 'data.extract': { ground: '#2b3a36', ink: 'light' }, 'text.subtitle': { ground: '#ffb65c', ink: 'dark' },
  'contacts.clean': { ground: '#33302c', ink: 'light' }, 'list.merge': { ground: '#d9cfe8', ink: 'dark' }, 'chain.condition': { ground: '#1f3440', ink: 'light' }, 'code.optimize': { ground: '#c9dcc4', ink: 'dark' }, custom: { ground: '#ff86be', ink: 'dark' },
}
export const lookOf = (id: string | undefined) => LOOK[id ?? ''] ?? { ground: '#2a2724', ink: 'light' as const }
