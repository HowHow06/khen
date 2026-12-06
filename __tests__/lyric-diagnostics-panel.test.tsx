import "@testing-library/jest-dom";
import LyricDiagnosticsPanel from "@/components/ppt-generator/LyricDiagnosticsPanel";
import { LyricWarning } from "@/lib/utils/ppt-generator/lyric-validation";
import { fireEvent, render, screen } from "@testing-library/react";

const ERROR: LyricWarning = {
  type: "error",
  code: "JSON_INVALID",
  message: "Line 5 is not a valid JSON object, so its settings are ignored.",
  suggestion: "Fix the JSON syntax. Keys and string values need double quotes.",
  lineNumber: 5,
  contentType: "main",
};

const WARNING: LyricWarning = {
  type: "warning",
  code: "DIRECTIVE_UNKNOWN",
  message: "Line 9 uses @khen-stage, which is not a known khen directive.",
  lineNumber: 9,
  contentType: "main",
};

const WHOLE_FILE: LyricWarning = {
  type: "error",
  code: "SECONDARY_SONG_COUNT",
  message: "Main lyrics have 2 songs but secondary lyrics have 1.",
  contentType: "secondary",
};

describe("LyricDiagnosticsPanel", () => {
  it("renders nothing when there is nothing to report", () => {
    const { container } = render(<LyricDiagnosticsPanel diagnostics={[]} />);

    expect(container).toBeEmptyDOMElement();
  });

  it("shows the counts, and each problem with severity, line, message and suggestion", () => {
    render(<LyricDiagnosticsPanel diagnostics={[ERROR, WARNING]} />);

    expect(
      screen.getByRole("button", { name: /1 error, 1 warning/ }),
    ).toBeInTheDocument();
    const [first, second] = screen.getAllByRole("listitem");
    expect(first).toHaveTextContent("Error");
    expect(first).toHaveTextContent("Line 5");
    expect(first).toHaveTextContent(
      "is not a valid JSON object, so its settings are ignored.",
    );
    expect(first).toHaveTextContent("Fix the JSON syntax.");
    expect(second).toHaveTextContent("Warning");
    expect(second).toHaveTextContent("Line 9");
  });

  it("moves to the line when a problem with a line is clicked", () => {
    const onSelectLine = jest.fn();
    render(
      <LyricDiagnosticsPanel
        diagnostics={[ERROR, WHOLE_FILE]}
        onSelectLine={onSelectLine}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: /Line 5/ }));

    expect(onSelectLine).toHaveBeenCalledWith(5);
    // A problem about the whole file has no line to go to.
    expect(
      screen.queryByRole("button", { name: /Main lyrics have 2 songs/ }),
    ).not.toBeInTheDocument();
    expect(screen.getByText(/Main lyrics have 2 songs/)).toBeInTheDocument();
  });

  it("lists problems without making them clickable when no onSelectLine is given", () => {
    // Editors leave onSelectLine out while the list is older than the text.
    render(<LyricDiagnosticsPanel diagnostics={[ERROR, WARNING]} />);

    expect(
      screen.queryByRole("button", { name: /Line 5/ }),
    ).not.toBeInTheDocument();
    expect(screen.getAllByRole("listitem")).toHaveLength(2);
  });

  it("collapses to the counts and expands again", () => {
    render(<LyricDiagnosticsPanel diagnostics={[ERROR]} />);
    const toggle = screen.getByRole("button", { name: /1 error/ });

    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByRole("listitem")).not.toBeInTheDocument();

    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    expect(screen.getAllByRole("listitem")).toHaveLength(1);
  });
});
