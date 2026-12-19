/** A scoped UI reporter; optional begin also supports standalone components. */
export type FeedbackReport = (body: string, type?: 'info' | 'error') => void;
export type PageNotifier = FeedbackReport & { begin?: (operation: string) => FeedbackReport };
