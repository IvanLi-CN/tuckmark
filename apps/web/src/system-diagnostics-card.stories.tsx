import type { Meta, StoryObj } from "@storybook/react-vite"
import { expect, within } from "storybook/test"

import { SystemDiagnosticsCard } from "./system-diagnostics-card.js"

const meta = {
  title: "Tuckmark/System/Diagnostics Card",
  component: SystemDiagnosticsCard,
  tags: ["autodocs"],
  parameters: {
    layout: "fullscreen",
  },
  render: () => (
    <div className="tm-theme-scope tm-theme-scope--light min-h-screen p-6">
      <section className="tm-system">
        <div className="tm-system__grid">
          <SystemDiagnosticsCard />
        </div>
      </section>
    </div>
  ),
} satisfies Meta<typeof SystemDiagnosticsCard>

export default meta

type Story = StoryObj<typeof meta>

export const Default: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement)
    await expect(canvas.getByText("诊断日志")).toBeInTheDocument()
    await expect(canvas.getByText("持久化模式")).toBeInTheDocument()
    await expect(canvas.getByText("保留策略")).toBeInTheDocument()
    await expect(canvas.getByText("最近错误")).toBeInTheDocument()
    await expect(canvas.getByRole("button", { name: /导出诊断包/ })).toBeInTheDocument()
    await expect(canvas.getByRole("button", { name: /清除诊断日志/ })).toBeInTheDocument()
  },
}
