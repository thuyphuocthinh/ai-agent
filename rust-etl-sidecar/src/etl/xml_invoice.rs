use std::collections::HashSet;
use std::fs;
use std::path::Path;

use quick_xml::escape::resolve_predefined_entity;
use quick_xml::events::Event;
use quick_xml::Reader;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct XmlParsedTable {
    pub suffix: Option<String>,
    pub rows: Vec<Vec<String>>,
}

const HEADER_COLS: [&str; 14] = [
    "invoice_key",
    "template_code",
    "serial",
    "invoice_no",
    "issue_date",
    "currency",
    "exchange_rate",
    "seller_name",
    "seller_mst",
    "buyer_name",
    "buyer_mst",
    "total_pre_tax",
    "total_vat",
    "total_amount",
];

const ITEM_COLS: [&str; 8] = [
    "invoice_key",
    "line_no",
    "item_name",
    "unit",
    "qty",
    "unit_price",
    "vat_rate",
    "line_amount",
];

#[derive(Default)]
struct Tt78Accumulator {
    headers: Vec<Vec<String>>,
    items: Vec<Vec<String>>,
    stack: Vec<String>,
    cur_hdr: Option<Vec<String>>,
    cur_item: Option<Vec<String>>,
    cur_items: Vec<Vec<String>>,
    text: String,
}

impl Tt78Accumulator {
    fn new() -> Self {
        Self {
            headers: vec![HEADER_COLS.iter().map(|s| (*s).to_string()).collect()],
            items: vec![ITEM_COLS.iter().map(|s| (*s).to_string()).collect()],
            ..Self::default()
        }
    }

    fn on_start(&mut self, tag: String) {
        self.text.clear();
        if tag == "HDon" {
            self.cur_hdr = Some(vec![String::new(); HEADER_COLS.len()]);
            self.cur_items.clear();
        } else if tag == "HHDVu" && self.cur_hdr.is_some() {
            self.cur_item = Some(vec![String::new(); ITEM_COLS.len()]);
        }
        self.stack.push(tag);
    }

    fn on_end(&mut self, tag: &str) {
        let val = self.text.trim().to_string();
        if !val.is_empty() {
            if let Some(row) = self.cur_item.as_mut() {
                if let Some(col) = item_col_index(tag) {
                    row[col] = val;
                }
            } else if let Some(row) = self.cur_hdr.as_mut() {
                let seller = self.stack.iter().any(|t| t == "NBan");
                let buyer = self.stack.iter().any(|t| t == "NMua");
                if let Some(col) = header_col_index(tag, seller, buyer) {
                    row[col] = val;
                }
            }
        }
        if tag == "HHDVu" {
            if let Some(row) = self.cur_item.take() {
                self.cur_items.push(row);
            }
        } else if tag == "HDon" {
            if let Some(mut row) = self.cur_hdr.take() {
                let key = format_invoice_key(&row[2], &row[3], self.headers.len());
                row[0] = key.clone();
                self.headers.push(row);
                for mut it in self.cur_items.drain(..) {
                    it[0] = key.clone();
                    self.items.push(it);
                }
            }
        }
        self.stack.pop();
        self.text.clear();
    }
}

pub fn parse_xml_tabular_sheets(path: &Path) -> Result<Vec<XmlParsedTable>, String> {
    let raw = fs::read_to_string(path).map_err(|e| e.to_string())?;
    parse_xml_str_tabular_sheets(&raw)
}

pub fn parse_xml_str_tabular_sheets(raw: &str) -> Result<Vec<XmlParsedTable>, String> {
    let clean = raw.strip_prefix('\u{FEFF}').unwrap_or(raw);
    let tt78 = parse_tt78(clean)?;
    if !tt78.is_empty() {
        return Ok(tt78);
    }
    parse_flat_records(clean)
}

fn header_col_index(tag: &str, in_seller: bool, in_buyer: bool) -> Option<usize> {
    match tag {
        "KHMSHDon" => Some(1),
        "KHHDon" => Some(2),
        "SHDon" => Some(3),
        "NLap" => Some(4),
        "DVTTe" => Some(5),
        "TGia" => Some(6),
        "Ten" if in_seller => Some(7),
        "MST" if in_seller => Some(8),
        "Ten" if in_buyer => Some(9),
        "MST" if in_buyer => Some(10),
        "TgTCThue" => Some(11),
        "TgTThue" => Some(12),
        "TgTTTBSo" => Some(13),
        _ => None,
    }
}

fn item_col_index(tag: &str) -> Option<usize> {
    match tag {
        "STT" => Some(1),
        "THHDVu" | "Ten" => Some(2),
        "DVTinh" => Some(3),
        "SLuong" => Some(4),
        "DGia" => Some(5),
        "TSuat" => Some(6),
        "ThTien" | "TgTien" => Some(7),
        _ => None,
    }
}

fn format_invoice_key(serial: &str, number: &str, seq: usize) -> String {
    match (serial.is_empty(), number.is_empty()) {
        (false, false) => format!("{serial}-{number}"),
        (true, false) => number.to_string(),
        _ => format!("HD-{seq}"),
    }
}

fn push_event_text(buf: &mut String, event: &Event<'_>) {
    match event {
        Event::Text(e) => {
            if let Ok(decoded) = e.decode() {
                buf.push_str(&decoded);
            }
        }
        Event::CData(e) => buf.push_str(&String::from_utf8_lossy(e.as_ref())),
        Event::GeneralRef(e) => {
            if let Ok(Some(ch)) = e.resolve_char_ref() {
                buf.push(ch);
            } else if let Ok(raw) = e.decode() {
                if let Some(resolved) = resolve_predefined_entity(&raw) {
                    buf.push_str(resolved);
                }
            }
        }
        _ => {}
    }
}

fn parse_tt78(xml: &str) -> Result<Vec<XmlParsedTable>, String> {
    let mut reader = Reader::from_str(xml);
    let mut acc = Tt78Accumulator::new();
    loop {
        match reader.read_event() {
            Ok(Event::Start(e)) => {
                acc.on_start(String::from_utf8_lossy(e.local_name().as_ref()).into_owned());
            }
            Ok(Event::End(e)) => {
                acc.on_end(&String::from_utf8_lossy(e.local_name().as_ref()));
            }
            Ok(Event::Eof) => {
                if !acc.stack.is_empty() {
                    return Err("Invalid XML: unexpected end of file".to_string());
                }
                break;
            }
            Ok(ref ev) => push_event_text(&mut acc.text, ev),
            Err(e) => return Err(format!("Invalid XML: {e}")),
        }
    }
    if acc.headers.len() <= 1 {
        return Ok(Vec::new());
    }
    let mut tables = vec![XmlParsedTable {
        suffix: Some("header".to_string()),
        rows: acc.headers,
    }];
    if acc.items.len() > 1 {
        tables.push(XmlParsedTable {
            suffix: Some("items".to_string()),
            rows: acc.items,
        });
    }
    Ok(tables)
}

fn parse_flat_records(xml: &str) -> Result<Vec<XmlParsedTable>, String> {
    let mut reader = Reader::from_str(xml);
    let (mut depth, mut text) = (0usize, String::new());
    let (mut cols, mut seen) = (Vec::new(), HashSet::new());
    let mut cur: Vec<(String, String)> = Vec::new();
    let mut rows = Vec::new();

    loop {
        match reader.read_event() {
            Ok(Event::Start(_)) => {
                depth += 1;
                if depth == 2 {
                    cur.clear();
                } else if depth == 3 {
                    text.clear();
                }
            }
            Ok(Event::End(e)) => {
                if depth == 3 {
                    let col = String::from_utf8_lossy(e.local_name().as_ref()).into_owned();
                    if seen.insert(col.clone()) {
                        cols.push(col.clone());
                    }
                    cur.push((col, text.trim().to_string()));
                } else if depth == 2 && !cur.is_empty() {
                    rows.push(std::mem::take(&mut cur));
                }
                depth = depth.saturating_sub(1);
            }
            Ok(Event::Eof) => {
                if depth > 0 {
                    return Err("Invalid XML: unexpected end of file".to_string());
                }
                break;
            }
            Ok(ref ev) if depth == 3 => push_event_text(&mut text, ev),
            Ok(_) => {}
            Err(e) => return Err(format!("Invalid XML: {e}")),
        }
    }
    if rows.is_empty() {
        return Ok(Vec::new());
    }
    let grid = build_flat_grid(&cols, rows);
    Ok(vec![XmlParsedTable {
        suffix: None,
        rows: grid,
    }])
}

fn build_flat_grid(cols: &[String], rows: Vec<Vec<(String, String)>>) -> Vec<Vec<String>> {
    let mut grid = vec![cols.to_vec()];
    for rec in rows {
        grid.push(
            cols.iter()
                .map(|c| {
                    rec.iter()
                        .find(|(k, _)| k == c)
                        .map(|(_, v)| v.clone())
                        .unwrap_or_default()
                })
                .collect(),
        );
    }
    grid
}

#[cfg(test)]
mod tests {
    use super::parse_xml_str_tabular_sheets;

    #[test]
    fn parses_tt78_einvoice_with_namespace_entities_and_leading_zeros() -> Result<(), String> {
        let xml = r#"<?xml version="1.0" encoding="UTF-8"?>
<inv:DSHDon xmlns:inv="http://tt78.vn">
  <inv:HDon><inv:DLHDon>
    <inv:TTChung><inv:SHDon>0001234</inv:SHDon><inv:NLap>2026-12-01</inv:NLap></inv:TTChung>
    <inv:NDHDon>
      <inv:NBan><inv:MST>0312345678</inv:MST><inv:Ten>Cong ty A &amp; B</inv:Ten></inv:NBan>
      <inv:DSHHDVu>
        <inv:HHDVu><inv:STT>1</inv:STT><inv:THHDVu>Goi &lt;Pro&gt;</inv:THHDVu><inv:ThTien>100000</inv:ThTien></inv:HHDVu>
        <inv:HHDVu><inv:STT>2</inv:STT><inv:THHDVu>Phi</inv:THHDVu><inv:ThTien>50000</inv:ThTien></inv:HHDVu>
      </inv:DSHHDVu>
      <inv:TToan><inv:TgTTTBSo>150000</inv:TgTTTBSo></inv:TToan>
    </inv:NDHDon>
  </inv:DLHDon></inv:HDon>
</inv:DSHDon>"#;
        let sheets = parse_xml_str_tabular_sheets(xml)?;
        assert_eq!(sheets.len(), 2);
        assert_eq!(sheets[0].suffix.as_deref(), Some("header"));
        assert_eq!(sheets[1].suffix.as_deref(), Some("items"));
        assert_eq!(sheets[0].rows[1][3], "0001234");
        assert!(sheets[0].rows[1].iter().any(|v| v == "0312345678"));
        assert!(sheets[0].rows[1].iter().any(|v| v == "Cong ty A & B"));
        assert_eq!(sheets[1].rows.len(), 3);
        assert!(sheets[1].rows[1].iter().any(|v| v == "Goi <Pro>"));
        Ok(())
    }

    #[test]
    fn falls_back_to_flat_repeating_xml_and_errors_on_malformed() -> Result<(), String> {
        let flat = "<records><rec><id>1</id><name>Alpha</name></rec><rec><id>2</id><note>Ok</note></rec></records>";
        let sheets = parse_xml_str_tabular_sheets(flat)?;
        assert_eq!(sheets.len(), 1);
        assert_eq!(sheets[0].suffix, None);
        assert_eq!(sheets[0].rows[0], vec!["id", "name", "note"]);
        assert_eq!(sheets[0].rows[1], vec!["1", "Alpha", ""]);
        assert_eq!(sheets[0].rows[2], vec!["2", "", "Ok"]);

        assert!(parse_xml_str_tabular_sheets("<HDon><DLHDon>broken").is_err());
        Ok(())
    }
}
