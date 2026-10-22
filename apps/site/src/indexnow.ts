/**
 * IndexNow key. Public by design: engines verify a submitter by fetching https://pagerless.dev/<key>.txt,
 * which the build writes. It authorizes nothing but "these URLs changed". Protocol: indexnow.org.
 */
export const INDEXNOW_KEY = "6f1d2c9a8b7e4f30a5c1d9e2b4f7a803";
