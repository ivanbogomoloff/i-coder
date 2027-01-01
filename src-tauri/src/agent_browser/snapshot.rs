use serde_json::Value;

const MAX_ELEMENTS: usize = 80;

#[derive(Clone)]
pub struct Draft {
    pub tag: String,
    pub role: String,
    pub name: Option<String>,
    pub placeholder: Option<String>,
    pub input_type: Option<String>,
    pub value: Option<String>,
    pub filled: bool,
    pub secret: bool,
    pub backend_id: Option<i64>,
}

pub fn interactive_nodes(tree: &Value) -> Vec<Draft> {
    let Some(nodes) = tree.get("nodes").and_then(|v| v.as_array()) else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for node in nodes {
        if node
            .get("ignored")
            .and_then(|v| v.as_bool())
            .unwrap_or(false)
        {
            continue;
        }
        let Some(role) = ax_string(node, "role") else {
            continue;
        };
        let Some((tag, input_type)) = describe(&role) else {
            continue;
        };
        let name = ax_string(node, "name").and_then(|text| nonempty(&text));
        let placeholder = property(node, "placeholder").and_then(|text| nonempty(&text));
        let secret = property_true(node, "protected") || input_type == Some("password");
        let raw_value = ax_string(node, "value").unwrap_or_default();
        let filled = !raw_value.is_empty();
        let value = if secret {
            None
        } else {
            nonempty(&raw_value)
        };
        out.push(Draft {
            tag: tag.to_string(),
            role,
            name,
            placeholder,
            input_type: if secret {
                Some("password".to_string())
            } else {
                input_type.map(str::to_string)
            },
            value,
            filled,
            secret,
            backend_id: node.get("backendDOMNodeId").and_then(|v| v.as_i64()),
        });
        if out.len() >= MAX_ELEMENTS {
            break;
        }
    }
    out
}

fn describe(role: &str) -> Option<(&'static str, Option<&'static str>)> {
    Some(match role {
        "link" => ("a", None),
        "button" => ("button", None),
        "textbox" => ("input", None),
        "searchbox" => ("input", Some("search")),
        "checkbox" | "switch" => ("input", Some("checkbox")),
        "radio" => ("input", Some("radio")),
        "combobox" => ("input", None),
        "slider" => ("input", Some("range")),
        "spinbutton" => ("input", Some("number")),
        "tab" | "menuitem" | "menuitemcheckbox" | "menuitemradio" | "option" => ("div", None),
        _ => return None,
    })
}

fn nonempty(text: &str) -> Option<String> {
    let clipped = clip(text, 80);
    if clipped.is_empty() {
        None
    } else {
        Some(clipped)
    }
}

fn clip(text: &str, max: usize) -> String {
    text.chars().take(max).collect()
}

fn ax_string(node: &Value, field: &str) -> Option<String> {
    let value = node.get(field)?;
    if let Some(text) = value.as_str() {
        return Some(text.to_string());
    }
    value
        .get("value")
        .and_then(|inner| inner.as_str())
        .map(str::to_string)
}

fn property(node: &Value, name: &str) -> Option<String> {
    let props = node.get("properties")?.as_array()?;
    for prop in props {
        if prop.get("name").and_then(|v| v.as_str()) == Some(name) {
            return ax_string(prop, "value");
        }
    }
    None
}

fn ax_bool(node: &Value, field: &str) -> Option<bool> {
    let value = node.get(field)?;
    if let Some(flag) = value.as_bool() {
        return Some(flag);
    }
    value.get("value").and_then(|inner| inner.as_bool())
}

fn property_true(node: &Value, name: &str) -> bool {
    let Some(props) = node.get("properties").and_then(|v| v.as_array()) else {
        return false;
    };
    for prop in props {
        if prop.get("name").and_then(|v| v.as_str()) == Some(name) {
            return ax_bool(prop, "value").unwrap_or(false);
        }
    }
    false
}

pub fn field_like(draft: &Draft) -> bool {
    matches!(
        draft.role.as_str(),
        "textbox" | "searchbox" | "combobox" | "spinbutton" | "slider"
    ) || draft.tag == "input"
}

const PAGE_SUMMARY_JS: &str = r#"(() => {
  const norm = (value) => String(value || "").replace(/\s+/g, " ").trim();
  const text = norm(document.body ? document.body.innerText : "").slice(0, 1500);
  const canvases = Array.from(document.querySelectorAll("canvas")).slice(0, 8).map((canvas) => {
    const rect = canvas.getBoundingClientRect();
    return {
      id: canvas.id || "",
      w: Math.round(canvas.width || rect.width || 0),
      h: Math.round(canvas.height || rect.height || 0)
    };
  });
  const clickable = [];
  const nodes = document.body ? document.body.querySelectorAll("*") : [];
  const maxScan = Math.min(nodes.length, 500);
  for (let i = 0; i < maxScan && clickable.length < 12; i++) {
    const el = nodes[i];
    const tag = String(el.tagName || "").toLowerCase();
    if (!tag || tag === "a" || tag === "button" || tag === "input" || tag === "textarea" || tag === "select") continue;
    if (el.getAttribute("role")) continue;
    let pointer = false;
    let onclick = false;
    try {
      onclick = el.hasAttribute("onclick");
      pointer = getComputedStyle(el).cursor === "pointer";
    } catch (e) {}
    if (!pointer && !onclick) continue;
    const rect = el.getBoundingClientRect();
    if (rect.width < 2 || rect.height < 2) continue;
    clickable.push({
      tag: tag,
      name: norm(el.innerText || el.id || "").slice(0, 80),
      x: Math.round(rect.left),
      y: Math.round(rect.top)
    });
  }
  return { text: text, canvases: canvases, clickable: clickable };
})()"#;

pub struct CanvasBox {
    pub id: String,
    pub w: i64,
    pub h: i64,
}

pub struct ClickHint {
    pub tag: String,
    pub name: String,
    pub x: i64,
    pub y: i64,
}

pub struct PageSummary {
    pub text: String,
    pub canvases: Vec<CanvasBox>,
    pub clickable: Vec<ClickHint>,
}

impl PageSummary {
    pub fn empty() -> Self {
        Self {
            text: String::new(),
            canvases: Vec::new(),
            clickable: Vec::new(),
        }
    }
}

pub fn page_summary_expression() -> &'static str {
    PAGE_SUMMARY_JS
}

pub fn parse_page_summary(value: &Value) -> PageSummary {
    let text = value
        .get("text")
        .and_then(|item| item.as_str())
        .map(|text| clip(text, 1500))
        .unwrap_or_default();
    let mut canvases = Vec::new();
    if let Some(list) = value.get("canvases").and_then(|item| item.as_array()) {
        for item in list.iter().take(8) {
            canvases.push(CanvasBox {
                id: item
                    .get("id")
                    .and_then(|value| value.as_str())
                    .map(|text| clip(text, 80))
                    .unwrap_or_default(),
                w: json_i64(item.get("w")),
                h: json_i64(item.get("h")),
            });
        }
    }
    let mut clickable = Vec::new();
    if let Some(list) = value.get("clickable").and_then(|item| item.as_array()) {
        for item in list.iter().take(12) {
            clickable.push(ClickHint {
                tag: item
                    .get("tag")
                    .and_then(|value| value.as_str())
                    .map(|text| clip(text, 40))
                    .filter(|text| !text.is_empty())
                    .unwrap_or_else(|| "el".to_string()),
                name: item
                    .get("name")
                    .and_then(|value| value.as_str())
                    .map(|text| clip(text, 80))
                    .unwrap_or_default(),
                x: json_i64(item.get("x")),
                y: json_i64(item.get("y")),
            });
        }
    }
    PageSummary {
        text,
        canvases,
        clickable,
    }
}

fn json_i64(value: Option<&Value>) -> i64 {
    let Some(value) = value else {
        return 0;
    };
    if let Some(n) = value.as_i64() {
        return n;
    }
    value.as_f64().map(|n| n.round() as i64).unwrap_or(0)
}

pub fn quad_rect(content: &[Value]) -> Option<(f64, f64, f64, f64)> {
    let nums: Vec<f64> = content.iter().filter_map(|value| value.as_f64()).collect();
    if nums.len() < 8 {
        return None;
    }
    let xs = [nums[0], nums[2], nums[4], nums[6]];
    let ys = [nums[1], nums[3], nums[5], nums[7]];
    let min_x = xs.into_iter().fold(f64::INFINITY, f64::min);
    let max_x = xs.into_iter().fold(f64::NEG_INFINITY, f64::max);
    let min_y = ys.into_iter().fold(f64::INFINITY, f64::min);
    let max_y = ys.into_iter().fold(f64::NEG_INFINITY, f64::max);
    let width = max_x - min_x;
    let height = max_y - min_y;
    if width < 1.0 || height < 1.0 {
        return None;
    }
    Some((min_x, min_y, width, height))
}

#[cfg(test)]
mod tests {
    use super::{interactive_nodes, quad_rect};
    use serde_json::json;

    #[test]
    fn numbers_interactive_nodes_and_skips_the_rest() {
        let tree = json!({
            "nodes": [
                {"role": {"value": "RootWebArea"}, "name": {"value": "Example"}, "childIds": ["2"]},
                {"role": {"value": "StaticText"}, "name": {"value": "Hello"}},
                {
                    "ignored": true,
                    "role": {"value": "button"},
                    "name": {"value": "Hidden"},
                    "backendDOMNodeId": 1
                },
                {
                    "role": {"value": "button"},
                    "name": {"value": "OK"},
                    "backendDOMNodeId": 7
                },
                {
                    "role": {"value": "textbox"},
                    "name": {"value": "Email"},
                    "backendDOMNodeId": 8,
                    "properties": [
                        {"name": "placeholder", "value": {"value": "you@example.com"}}
                    ],
                    "value": {"value": "admin"}
                },
                {
                    "role": {"value": "textbox"},
                    "name": {"value": "Password"},
                    "backendDOMNodeId": 9,
                    "value": {"value": "secret"},
                    "properties": [
                        {"name": "protected", "value": {"type": "boolean", "value": true}}
                    ]
                }
            ]
        });
        let nodes = interactive_nodes(&tree);
        assert_eq!(nodes.len(), 3);
        assert_eq!(nodes[0].tag, "button");
        assert_eq!(nodes[0].role, "button");
        assert_eq!(nodes[0].name.as_deref(), Some("OK"));
        assert_eq!(nodes[0].backend_id, Some(7));
        assert_eq!(nodes[1].tag, "input");
        assert_eq!(nodes[1].placeholder.as_deref(), Some("you@example.com"));
        assert_eq!(nodes[1].name.as_deref(), Some("Email"));
        assert_eq!(nodes[1].value.as_deref(), Some("admin"));
        assert!(nodes[1].filled);
        assert!(!nodes[1].secret);
        assert_eq!(nodes[2].input_type.as_deref(), Some("password"));
        assert!(nodes[2].secret);
        assert!(nodes[2].filled);
        assert_eq!(nodes[2].value, None);
    }

    #[test]
    fn summary_script_reads_text_canvas_and_pointer() {
        let script = super::page_summary_expression();
        assert!(script.contains("innerText"));
        assert!(script.contains("canvas"));
        assert!(script.contains("pointer"));
        assert!(script.contains("onclick"));
    }

    #[test]
    fn page_summary_keeps_text_canvas_and_clickable() {
        let summary = super::parse_page_summary(&json!({
            "text": "Пистолет Убито: 0",
            "canvases": [{"id": "game", "w": 800, "h": 600}],
            "clickable": [{"tag": "div", "name": "Кликните для начала игры", "x": 10, "y": 20}]
        }));
        assert_eq!(summary.text, "Пистолет Убито: 0");
        assert_eq!(summary.canvases.len(), 1);
        assert_eq!(summary.canvases[0].id, "game");
        assert_eq!((summary.canvases[0].w, summary.canvases[0].h), (800, 600));
        assert_eq!(summary.clickable.len(), 1);
        assert_eq!(summary.clickable[0].tag, "div");
        assert_eq!(summary.clickable[0].name, "Кликните для начала игры");
        assert_eq!((summary.clickable[0].x, summary.clickable[0].y), (10, 20));
    }

    #[test]
    fn page_summary_clips_text_and_extra_nodes() {
        let text = "я".repeat(2000);
        let canvases: Vec<_> = (0..10)
            .map(|i| json!({"id": format!("c{i}"), "w": i, "h": 1}))
            .collect();
        let summary = super::parse_page_summary(&json!({
            "text": text,
            "canvases": canvases,
            "clickable": [{"tag": "", "w": 1.6}]
        }));
        assert_eq!(summary.text.chars().count(), 1500);
        assert_eq!(summary.canvases.len(), 8);
        assert_eq!(summary.clickable[0].tag, "el");
        assert_eq!(summary.clickable[0].x, 0);
    }

    #[test]
    fn quad_uses_the_content_box() {
        let content = json!([10.0, 20.0, 30.0, 20.0, 30.0, 40.0, 10.0, 40.0]);
        let (x, y, w, h) = quad_rect(content.as_array().unwrap()).unwrap();
        assert_eq!((x, y, w, h), (10.0, 20.0, 20.0, 20.0));
    }
}
