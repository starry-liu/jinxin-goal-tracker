// Plain tsc resolves single-file imports here. vue-tsc checks their templates during build.
declare module '*.vue' {
  import type { DefineComponent } from 'vue'
  const component: DefineComponent
  export default component
}
