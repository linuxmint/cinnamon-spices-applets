/** @returns The stack with each run of MobX frames replaced by a single line */
export function fold_mobx_frames(stack: string): string {
    return stack.replace(
        /(?:.*\/_vendor\/mobx\.js.*\n)+/g,
        "[MobX propagation]\n",
    );
}
