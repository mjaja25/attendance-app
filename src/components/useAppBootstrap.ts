"use client";

import {
  useAppBootstrapContext,
  type AppBootstrapContextValue,
} from "./AppBootstrapProvider";

export function useAppBootstrap(): AppBootstrapContextValue {
  return useAppBootstrapContext();
}
