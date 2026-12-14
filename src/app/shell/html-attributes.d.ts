// Attributes newer than @types/react: invoker commands, focusgroup and closedby.
export {};

declare module "react" {
  interface ButtonHTMLAttributes<T> {
    /** The id of the element `command` acts on (invoker commands). */
    commandfor?: string | undefined;
    command?: "toggle-popover" | "show-popover" | "hide-popover" | undefined;
  }
  interface DialogHTMLAttributes<T> {
    /** What closes the dialog besides script: "any" adds a click outside to Esc. */
    closedby?: "any" | "closerequest" | "none" | undefined;
  }
  interface HTMLAttributes<T> {
    /** Arrow-key focus among the children, e.g. "menu nomemory". */
    focusgroup?: string | undefined;
  }
}
