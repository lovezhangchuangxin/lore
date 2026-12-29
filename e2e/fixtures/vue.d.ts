// The browser loads SFCs through Vite. The UI package checks their real
// props and templates with vue-tsc, while the harness uses plain tsc.
declare module "*.vue" {
  const component: object;
  export default component;
}
