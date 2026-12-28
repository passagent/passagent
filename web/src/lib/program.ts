/** The name a package has once it is installed. What the server gives is a name on npm or the address of a packed file, like https://…/pkg/some-cli.tgz. */
export const programOf = (spec: string | undefined): string => spec?.replace(/\.tgz$/, '').split('/').pop() || '<package>'
