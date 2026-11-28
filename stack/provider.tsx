// Server component. The package converts the Stack client class to JSON
// before it reaches a Client Component. Marking this file 'use client'
// would make that class cross the boundary and fail the production build.
export { StackProvider } from '@stackframe/stack';
