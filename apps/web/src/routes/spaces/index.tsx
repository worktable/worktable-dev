import { createFileRoute } from "@tanstack/react-router"
import { AllSpaces } from "@/components/spaces/all-spaces"

export const Route = createFileRoute("/spaces/")({
  ssr: false,
  component: AllSpaces,
})
