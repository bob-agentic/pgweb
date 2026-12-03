var appInfo             = {};
var appFeatures         = {};
var editor              = null;
var connected           = false;
var bookmarks           = {};
var default_rows_limit  = 100;
var currentObject       = null;
var autocompleteObjects = [];
var inputResizing       = false;
var inputResizeOffset   = null;

var filterOptions = {
  "equal":      "= 'DATA'",
  "not_equal":  "!= 'DATA'",
  "greater":    "> 'DATA'" ,
  "greater_eq": ">= 'DATA'",
  "less":       "< 'DATA'",
  "less_eq":    "<= 'DATA'",
  "like":       "LIKE 'DATA'",
  "ilike":      "ILIKE 'DATA'",
  "null":       "IS NULL",
  "not_null":   "IS NOT NULL"
};

function getSessionId() {
  var id = sessionStorage.getItem("session_id");

  if (!id) {
    id = guid();
    sessionStorage.setItem("session_id", id);
  }

  return id;
}

function setRowsLimit(num) {
  localStorage.setItem("rows_limit", num);
}

function getRowsLimit() {
  return parseInt(localStorage.getItem("rows_limit") || default_rows_limit);
}

function getPaginationOffset() {
  var page  = $(".current-page").data("page");
  var limit = getRowsLimit();
  return (page - 1) * limit;
}

function getPagesCount(rowsCount) {
  var limit = getRowsLimit();
  var num = parseInt(rowsCount / limit);

  if ((num * limit) < rowsCount) {
    num++;
  }

  return num;
}

function apiCall(method, path, params, cb) {
  var timeout = appFeatures.query_timeout;
  if (timeout == null) {
    timeout = 300; // in seconds
  }

  $.ajax({
    timeout: timeout * 1000, // in milliseconds
    url: "api" + path,
    method: method,
    cache: false,
    data: params,
    headers: {
      "x-session-id": getSessionId()
    },
    success: cb,
    error: function(xhr, status, data) {
      switch(status) {
        case "error":
          if (xhr.readyState == 0) { // 0 = UNSENT
            showErrorBanner("Sorry, something went wrong with your request. Refresh the page and try again!");
          }
          break;
        case "timeout":
          return cb({ error: "Query timeout after " + timeout + "s" });
      }

      var responseText;
      try {
        responseText = jQuery.parseJSON(xhr.responseText);
      }
      catch {
        responseText = { error: "Failed to parse the JSON response." };
      }
      cb(responseText);
    }
  });
}

function getInfo(cb)                        { apiCall("get", "/info", {}, cb); }
function getConnection(cb)                  { apiCall("get", "/connection", {}, cb); }
function getServerSettings(cb)              { apiCall("get", "/server_settings", {}, cb); }
function getSchemas(cb)                     { apiCall("get", "/schemas", {}, cb); }
function getObjects(cb)                     { apiCall("get", "/objects", {}, cb); }
function getTables(cb)                      { apiCall("get", "/tables", {}, cb); }
function getTableRows(table, opts, cb)      { apiCall("get", "/tables/" + table + "/rows", opts, cb); }
function getTableStructure(table, opts, cb) { apiCall("get", "/tables/" + table, opts, cb); }
function getTableIndexes(table, cb)         { apiCall("get", "/tables/" + table + "/indexes", {}, cb); }
function getTableConstraints(table, cb)     { apiCall("get", "/tables/" + table + "/constraints", {}, cb); }
function getTablesStats(cb)                 { apiCall("get", "/tables_stats", {}, cb); }
function getFunction(id, cb)                { apiCall("get", "/functions/" + id, {}, cb); }
function getHistory(cb)                     { apiCall("get", "/history", {}, cb); }
function getBookmarks(cb)                   { apiCall("get", "/bookmarks", {}, cb); }
function executeQuery(query, cb)            { apiCall("post", "/query", { query: query }, cb); }
function explainQuery(query, cb)            { apiCall("post", "/explain", { query: query }, cb); }
function analyzeQuery(query, cb)            { apiCall("post", "/analyze", { query: query }, cb); }
function disconnect(cb)                     { apiCall("post", "/disconnect", {}, cb); }

function encodeQuery(query) {
  return Base64.encode(query).replace(/\+/g, "-").replace(/\//g, "_").replace(/=/g, ".");
}

function showErrorBanner(text) {
  if (window.errBannerTimeout != null) {
    clearTimeout(window.errBannerTimeout);
  }

  window.errBannerTimeout = setTimeout(function() {
    $("#error_banner").fadeOut("fast").text("");
  }, 3000);

  $("#error_banner").text(text).show();
}

function buildSchemaSection(name, objects) {
  var section = "";

  var titles = {
    "table":             "Tables",
    "view":              "Views",
    "materialized_view": "Materialized Views",
    "function":          "Functions",
    "sequence":          "Sequences"
  };

  var icons = {
    "table":             '<i class="fa fa-table"></i>',
    "view":              '<i class="fa fa-table"></i>',
    "materialized_view": '<i class="fa fa-table"></i>',
    "function":          '<i class="fa fa-bolt"></i>',
    "sequence":          '<i class="fa fa-circle-o"></i>'
  };

  var klass = "";
  if (name == "public") klass = "expanded";

  section += "<div class='schema " + klass + "'>";
  section += "<div class='schema-name'><i class='fa fa-folder-o'></i><i class='fa fa-folder-open-o'></i> " + name + "</div>";
  section += "<div class='schema-container'>";

  ["table", "view", "materialized_view", "function", "sequence"].forEach(function(group) {
    group_klass = "";
    if (name == "public" && group == "table") group_klass = "expanded";

    section += "<div class='schema-group " + group_klass + "'>";
    section += "<div class='schema-group-title'><i class='fa fa-chevron-right'></i><i class='fa fa-chevron-down'></i> " + titles[group] + " <span class='schema-group-count'>" + objects[group].length + "</span></div>";
    section += "<ul data-group='" + group + "'>";

    if (objects[group]) {
      objects[group].forEach(function(item) {
        var id = name + "." + item.name;

        // Use function OID since multiple functions with the same name might exist
        if (group == "function") {
          id = item.oid;
        }

        section += "<li class='schema-item schema-" + group + "' data-type='" + group + "' data-id='" + id + "' data-name='" + item.name + "'>" + icons[group] + "&nbsp;" + item.name + "</li>";
      });
      section += "</ul></div>";
    }
  });

  section += "</div></div>";

  return section;
}

function loadLocalQueries() {
  if (!appFeatures.local_queries) return;

  $("body").on("click", "a.load-local-query", function(e) {
    var id = $(this).data("id");

    apiCall("get", "/local_queries/" + id, {}, function(resp) {
      editor.setValue(resp.query);
      editor.clearSelection();
    });
  });

  apiCall("get", "/local_queries", {}, function(resp) {
    if (resp.error) return;

    var container = $("#load-query-dropdown").find(".dropdown-menu");

    resp.forEach(function(item) {
      var title = item.title || item.id;
      $("<li><a href='#' class='load-local-query' data-id='" + item.id + "'>" + title + "</a></li>").appendTo(container);
    });

    if (resp.length > 0) $("#load-local-query").prop("disabled", "");
    $("#load-query-dropdown").show();
  });
}

function loadSchemas() {
  $("#objects").html("");

  var emptyObjectList = function() {
    return {
      table: [],
      view: [],
      materialized_view: [],
      function: [],
      sequence: []
    }
  }

  getSchemas(function(schemasData) {
    if (schemasData.error) {
      pwcNotify("Error while fetching schemas: " + schemasData.error);
      return;
    }

    getObjects(function(data) {
      if (data.error) {
        pwcNotify("Error while fetching database objects: " + data.error);
        return;
      }

      if (Object.keys(data).length == 0) {
        data["public"] = emptyObjectList();
      }

      for (schemaName of schemasData) {
        // Allow users to see empty schemas if we dont have any objects in them
        if (!data[schemaName]) {
          data[schemaName] = emptyObjectList();
        }

        $(buildSchemaSection(schemaName, data[schemaName])).appendTo("#objects");
      }

      if (Object.keys(data).length == 1) {
        $(".schema").addClass("expanded");
      }

      // Clear out all autocomplete objects
      autocompleteObjects = [];
      for (schema in data) {
        for (kind in data[schema]) {
          if (!(kind == "table" || kind == "view" || kind == "materialized_view" || kind == "function")) {
            continue
          }

          for (item in data[schema][kind]) {
            autocompleteObjects.push({
              caption: data[schema][kind][item].name,
              value: data[schema][kind][item].name,
              meta: kind
            });
          }
        }
      }

      bindContextMenus();
    });
  });
}

function escapeHtml(str) {
  if (str != null || str != undefined) {
    return jQuery("<div/>").text(str).html();
  }

  return "<span class='null'>null</span>";
}

function unescapeHtml(str){
  var e = document.createElement("div");
  e.innerHTML = str;
  return e.childNodes.length === 0 ? "" : e.childNodes[0].nodeValue;
}

function getCurrentObject() {
  return currentObject || { name: "", type: "" };
}

function resetTable() {
  $("body").removeClass("pwc-details-open");
  $("#results_header").html("");
  $("#results_body").html("");
  $("#results_view").html("").hide();

  $("#results").
    data("mode", "").
    removeClass("empty").
    removeClass("no-crop").
    show();
}

function performTableAction(table, action, el, confirmed) {
  if ((action == "truncate" || action == "delete") && !confirmed) {
    pwcConfirm({
      title: (action == "truncate" ? "Truncate " : "Drop table ") + table + "?",
      message: action == "truncate" ? "Every row is deleted. The table stays." : "The table and its data are removed.",
      ok: action == "truncate" ? "Truncate" : "Drop table", danger: true
    }, function() { performTableAction(table, action, el, true); });
    return;
  }

  switch(action) {
    case "truncate":
      executeQuery("TRUNCATE TABLE " + table, function(data) {
        if (data.error) pwcNotify(data.error);
        resetTable();
      });
      break;
    case "delete":
      executeQuery("DROP TABLE " + table, function(data) {
        if (data.error) pwcNotify(data.error);
        loadSchemas();
        resetTable();
      });
      break;
    case "export":
      var format = el.data("format");
      var db = $("#current_database").text();
      var filename = db + "." + table + "." + format;
      var query = "SELECT * FROM " + table;
      openInNewWindow("api/query", { "format": format, "filename": filename, "query": query });
      break;
    case "dump":
      openInNewWindow("api/export", { "table": table });
      break;
    case "copy":
      copyToClipboard(table.split('.')[1]);
      break;
    case "analyze":
      executeQuery("ANALYZE " + table, function(data) {
        if (data.error) pwcNotify(data.error);
        resetTable();
      });
      break;
  }
}

function performViewAction(view, action, el, confirmed) {
  if (action == "delete" && !confirmed) {
    pwcConfirm({ title: "Drop view " + view + "?", message: "The view definition is removed.", ok: "Drop view", danger: true },
      function() { performViewAction(view, action, el, true); });
    return;
  }

  switch(action) {
    case "delete":
      executeQuery("DROP VIEW " + view, function(data) {
        if (data.error) pwcNotify(data.error);
        loadSchemas();
        resetTable();
      });
      break;
    case "export":
      var format = el.data("format");
      var db = $("#current_database").text();
      var filename = db + "." + view + "." + format;
      var query = "SELECT * FROM " + view;
      openInNewWindow("api/query", { "format": format, "filename": filename, "query": query });
      break;
    case "copy":
      copyToClipboard(view.split('.')[1]);
      break;
    case "copy_def":
      executeQuery("SELECT pg_get_viewdef('" + view + "', true);", function(data) {
        if (data.error) {
          pwcNotify(data.error);
          return;
        }
        copyToClipboard(data.rows[0]);
      });
      break;
    case "view_def":
      executeQuery("SELECT pg_get_viewdef('" + view + "', true);", function(data) {
        if (data.error) {
          pwcNotify(data.error);
          return;
        }
        showViewDefinition(view, data.rows[0]);
      });
      break;
  }
}

function performRowAction(action, value, confirmed) {
  if (action == "stop_query") {
    if (!confirmed) {
      pwcConfirm({ title: "Stop this query?", message: "Backend " + value + " gets a cancel request.", ok: "Stop query", danger: true },
        function() { performRowAction(action, value, true); });
      return;
    }
    executeQuery("SELECT pg_cancel_backend(" + value + ");", function(data) {
      if (data.error) pwcNotify(data.error);
      setTimeout(showActivityPanel, 1000);
    });
  }
}

function sortArrow(direction) {
  switch (direction) {
    case "ASC":
      return "&#x25B2;";
    case "DESC":
      return "&#x25BC;";
    default:
      return "";
  }
}

function buildTable(results, sortColumn, sortOrder, options) {
  if (!options) options = {};
  var action = options.action;

  resetTable();

  if (results.error) {
    $("#results_header").html("");
    $("#results_body").html("<tr><td>ERROR: " + results.error + "</tr></tr>");
    return;
  }

  if (results.rows.length == 0) {
    $("#results_header").html("");
    $("#results_body").html("<tr><td>No records found</td></tr>");
    if (results.stats) {
      $("#result-rows-count").html(results.stats.query_duration_ms + " ms");
    } else {
      $("#result-rows-count").html("");
    }
    $("#results").addClass("empty");
    return;
  }

  var cols = "";
  var rows = "";

  results.columns.forEach(function(col) {
    if (col === sortColumn) {
      cols += "<th class='table-header-col active' data-name='" + col + "' data-order=" + sortOrder + ">" + col + "&nbsp;" + sortArrow(sortOrder) + "</th>";
    } else {
      cols += "<th class='table-header-col' data-name='" + col + "'>" + col + "</th>";
    }
  });

  // No header to make the column non-sortable
  if (action) {
    cols += "<th></th>";

    // Determine which column contains the data attribute
    action.dataColumn = results.columns.indexOf(action.data);
  }

  results.rows.forEach(function(row) {
    var r = "";

    // Add all actual row data here
    for (i in row) {
      r += "<td data-col='" + i + "'><div>" + escapeHtml(row[i]) + "</div></td>";
    }

    // Add row action button
    if (action) {
      r += "<td><a class='btn btn-xs btn-" + action.style + " row-action' data-action='" + action.name + "' data-value='" + row[action.dataColumn] + "' href='#'>" + action.title + "</a></td>";
    }

    rows += "<tr>" + r + "</tr>";
  });

  $("#results_header").html(cols);
  $("#results_body").html(rows);

  // Show number of rows rendered on the page
  if (results.stats) {
    $("#result-rows-count").html(results.stats.rows_count + " rows in " + results.stats.query_duration_ms + " ms");
  } else {
    $("#result-rows-count").html(results.rows.length + " rows");
  }
}

function setCurrentTab(id) {
  // Pagination should only be visible on rows tab
  if (id != "table_content") {
    $("#body").removeClass("with-pagination");
  }

  $("#nav ul li.selected").removeClass("selected");
  $("#" + id).addClass("selected");

  // Persist tab selection into the session storage
  sessionStorage.setItem("tab", id);
}

function showQueryHistory() {
  getHistory(function(data) {
    var rows = [];

    for(i in data) {
      rows.unshift([parseInt(i) + 1, data[i].query, data[i].timestamp]);
    }

    buildTable({ columns: ["id", "query", "timestamp"], rows: rows });

    setCurrentTab("table_history");
    $("#input").hide();
    $("#body").prop("class", "full");
    $("#results").addClass("no-crop");
  });
}

function showTableIndexes() {
  var name = getCurrentObject().name;

  if (name.length == 0) {
    pwcNotify("Please select a table!");
    return;
  }

  getTableIndexes(name, function(data) {
    setCurrentTab("table_indexes");
    buildTable(data);

    $("#input").hide();
    $("#body").prop("class", "full");
    $("#results").addClass("no-crop");
  });
}

function showTableConstraints() {
  var name = getCurrentObject().name;

  if (name.length == 0) {
    pwcNotify("Please select a table!");
    return;
  }

  getTableConstraints(name, function(data) {
    setCurrentTab("table_constraints");
    buildTable(data);

    $("#input").hide();
    $("#body").prop("class", "full");
    $("#results").addClass("no-crop");
  });
}

function showTableInfo() {
  var name = getCurrentObject().name;

  if (name.length == 0) {
    pwcNotify("Please select a table!");
    return;
  }

  apiCall("get", "/tables/" + name + "/info", {}, function(data) {
    $(".table-information .lines").show();
    $("#table_total_size").text(data.total_size);
    $("#table_data_size").text(data.data_size);
    $("#table_index_size").text(data.index_size);
    $("#table_rows_count").text(data.rows_count);
    $("#table_encoding").text("Unknown");
  });

  buildTableFilters(name, getCurrentObject().type);
}

function updatePaginator(pagination) {
  if (!pagination) {
    $(".current-page").data("page", 1).data("pages", 1);
    $("button.page").text("1 of 1");
    $(".prev-page, .next-page").prop("disabled", "disabled");
    return;
  }

  $(".current-page").
    data("page", pagination.page).
    data("pages", pagination.pages_count);

  if (pagination.page > 1) {
    $(".prev-page").prop("disabled", "");
  }
  else {
    $(".prev-page").prop("disabled", "disabled");
  }

  if (pagination.pages_count > 1 && pagination.page < pagination.pages_count) {
    $(".next-page").prop("disabled", "");
  }
  else {
    $(".next-page").prop("disabled", "disabled");
  }

  $("#total_records").text(pagination.rows_count);
  if (pagination.pages_count == 0) pagination.pages_count = 1;
  $("button.page").text(pagination.page + " of " + pagination.pages_count);
}

function showTableContent(sortColumn, sortOrder) {
  var name = getCurrentObject().name;

  // pwc: rows come back in primary-key order unless a header was clicked (like desktop clients)
  if (!sortColumn && name && getCurrentObject().type == "table") {
    if (!(name in pwcDefaultSort)) {
      pwcLoadDefaultSort(name, function() { showTableContent(sortColumn, sortOrder); });
      return;
    }
    if (pwcDefaultSort[name]) { sortColumn = pwcDefaultSort[name]; sortOrder = "ASC"; }
  }

  if (name.length == 0) {
    pwcNotify("Please select a table!");
    return;
  }

  if (getCurrentObject().type == "function") {
    pwcNotify("Cant view rows for a function");
    return;
  }

  var opts = {
    limit:       getRowsLimit(),
    offset:      getPaginationOffset(),
    sort_column: sortColumn,
    sort_order:  sortOrder
  };

  // pwc: conditions (AND/OR) or a hand-written WHERE clause
  var where = pwcFilterWhere();
  if (where) opts["where"] = where;

  getTableRows(name, opts, function(data) {
    $("#input").hide();
    $("#body").prop("class", "with-pagination");

    buildTable(data, sortColumn, sortOrder);
    setCurrentTab("table_content");
    updatePaginator(data.pagination);

    $("#results").data("mode", "browse").data("table", name);
  });
}

function showPaginatedTableContent() {
  var activeColumn = $("#results th.active");
  var sortColumn = null;
  var sortOrder = null;

  if (activeColumn.length) {
    sortColumn = activeColumn.data("name");
    sortOrder = activeColumn.data("order");
  }

  showTableContent(sortColumn, sortOrder);
}

function showDatabaseStats() {
  getTablesStats(function(data) {
    buildTable(data);

    setCurrentTab("table_structure");
    $("#input").hide();
    $("#body").prop("class", "full");
    $("#results").addClass("no-crop");
  });
}

function downloadDatabaseStats() {
  openInNewWindow("api/tables_stats", { format: "csv", export: "true" });
}

function showServerSettings() {
  getServerSettings(function(data) {
    buildTable(data);

    setCurrentTab("table_content");
    $("#input").hide();
    $("#body").prop("class", "full");
    $("#results").addClass("no-crop");
  });
}

function showTableStructure() {
  var name = getCurrentObject().name;

  if (name.length == 0) {
    pwcNotify("Please select a table!");
    return;
  }

  setCurrentTab("table_structure");

  $("#input").hide();
  $("#body").prop("class", "full");

  getTableStructure(name, { type: getCurrentObject().type }, function(data) {
    if (getCurrentObject().type == "function") {
      var name = data.rows[0][data.columns.indexOf("proname")];
      var definition = data.rows[0][data.columns.indexOf("functiondef")];
      showFunctionDefinition(name, definition);
      return
    }

    buildTable(data);
    $("#results").addClass("no-crop");
  });
}

function showViewDefinition(viewName, viewDefintion) {
  setCurrentTab("table_structure");
  renderResultsView("View definition for: <strong>" + viewName + "</strong>", viewDefintion);
}

function showFunctionDefinition(functionName, definition) {
  setCurrentTab("table_structure");
  renderResultsView("Function definition for: <strong>" + functionName + "</strong>", definition)
}

function renderResultsView(title, content) {
  $("#results").addClass("no-crop");
  $("#input").hide();
  $("#body").prop("class", "full");
  $("#results").hide();

  var title = $("<div/>").prop("class", "title").html(title);
  var content = $("<pre/>").text(content);

  $("<div/>").
    html("<i class='fa fa-copy'></i>").
    addClass("copy").
    appendTo(content);

  $("#results_view").html("");
  title.appendTo("#results_view");
  content.appendTo("#results_view");
  $("#results_view").show();
}

function showQueryPanel() {
  if (!$("#table_query").hasClass("selected")) {
    resetTable();
  }

  setCurrentTab("table_query");
  editor.focus();

  $("#input").show();
  $("#body").prop("class", "")
}

function showConnectionPanel() {
  setCurrentTab("table_connection");
  $("#input").hide();
  $("#body").addClass("full");

  getConnection(function(data) {
    var rows = [];

    for(key in data) {
      rows.push([key, data[key]]);
    }

    buildTable({
      columns: ["attribute", "value"],
      rows: rows
    });
  });
}

function showActivityPanel() {
  var options = {
    action: {
      name: "stop_query",
      title: "stop",
      data: "pid",
      style: "danger"
    }
  }

  setCurrentTab("table_activity");
  $("#input").hide();
  $("#body").addClass("full");

  apiCall("get", "/activity", {}, function(data) {
    buildTable(data, null, null, options);
  });
}

function showQueryProgressMessage() {
  $("#run, #explain-dropdown-toggle, #csv, #json, #xml, #load-local-query").prop("disabled", true);
  $("#explain-dropdown").removeClass("open");
  $("#query_progress").show();
}

function hideQueryProgressMessage() {
  $("#run, #explain-dropdown-toggle, #csv, #json, #xml, #load-local-query").prop("disabled", false);
  $("#query_progress").hide();
}

function getEditorSelection() {
  // Return the exact selection if user has one
  var query = $.trim(editor.getSelectedText());
  if (query.length > 0) {
    return query;
  }

  query = editor.getValue();

  // Determine which query we should run when there are multiple queries without a delimiter
  if (query.indexOf(";") == -1) {
    var subquery = getSubquery(query, editor.getCursorPosition());

    if (subquery) {
      // Highlight query selection so user knows what is being executed
      if (subquery.numChunks > 1) {
        editor.selection.setSelectionRange({
          start: { row: subquery.startRow, column: 0 },
          end: { row: subquery.endRow, column: 0 },
        })
      }

      return subquery.text;
    }
  }

  return query;
}

function getSubquery(text, cursor) {
  var lines = text.split("\n");
  var startRow = undefined;
  var numChunks = 0;
  var ranges = [];

  for (i = 0; i < lines.length; i++) {
    if (lines[i].trim().length == 0) {
      if (startRow >= 0 && cursor.row >= startRow && cursor.row <= i) {
        ranges.push([startRow, i]);
      }

      numChunks++;
      startRow = undefined;
      continue;
    }

    if (startRow === undefined) {
      startRow = i;
    }

    if (i == lines.length - 1) {
      ranges.push([startRow, i + 1]);
      numChunks++;
    }
  }

  if (ranges.length > 0) {
    return {
      text: lines.slice(ranges[0][0], ranges[0][1]).join("\n"),
      startRow: ranges[0][0],
      endRow: ranges[0][1],
      numChunks: numChunks
    };
  }
}

function runQuery() {
  setCurrentTab("table_query");
  showQueryProgressMessage();

  var query = getEditorSelection();
  if (query.length == 0) {
    hideQueryProgressMessage();
    return;
  }

  executeQuery(query, function(data) {
    buildTable(data);

    hideQueryProgressMessage();
    $("#input").show();
    $("#body").removeClass("full");
    $("#results").data("mode", "query");

    if (query.toLowerCase().indexOf("explain") != -1) {
      $("#results").addClass("no-crop");
    }

    // Reload objects list if anything was created/deleted
    if (query.match(/(create|drop)\s/i)) {
      loadSchemas();
    }
  });
}

function runExplain() {
  setCurrentTab("table_query");
  showQueryProgressMessage();

  var query = getEditorSelection();
  if (query.length == 0) {
    hideQueryProgressMessage();
    return;
  }

  explainQuery(query, function(data) {
    buildTable(data);

    hideQueryProgressMessage();
    $("#input").show();
    $("#body").removeClass("full");
    $("#results").addClass("no-crop");
  });
}

function runAnalyze() {
  setCurrentTab("table_query");
  showQueryProgressMessage();

  var query = getEditorSelection();
  if (query.length == 0) {
    hideQueryProgressMessage();
    return;
  }

  analyzeQuery(query, function(data) {
    buildTable(data);

    hideQueryProgressMessage();
    $("#input").show();
    $("#body").removeClass("full");
    $("#results").addClass("no-crop");
  });
}

function generateURL(path, params) {
  var url = new URL(window.location.href.split("#")[0]);

  url.pathname += path;
  for (key in params) {
    url.searchParams.append(key, params[key]);
  }

  // Automatically append session id so we dont have to do that everywhere
  url.searchParams.append("_session_id", getSessionId());

  return url.toString();
}

function openInNewWindow(path, params) {
  var url = generateURL(path, params);
  var win = window.open(url, '_blank');
  win.focus();
}

function exportTo(format) {
  var query = getEditorSelection();
  if (query.length == 0) {
    return;
  }

  setCurrentTab("table_query");

  openInNewWindow("api/query", {
    "format": format,
    "query": encodeQuery(query)
  })
}

// Fetch all unique values for the selected column in the table
function showUniqueColumnsValues(table, column, showCounts) {
  var query = 'SELECT DISTINCT "' + column + '" FROM ' + table;

  // Display results ordered by counts.
  // This could be slow on large sets without an index.
  if (showCounts) {
    query = 'SELECT DISTINCT "' + column + '", COUNT(1) AS total_count FROM ' + table + ' GROUP BY "' + column + '" ORDER BY total_count DESC';
  }

  executeQuery(query, function(data) {
    $("#input").hide();
    $("#body").prop("class", "full");
    $("#results").data("mode", "query");
    buildTable(data);
  });
}

// Show numeric stats on the field
function showFieldNumStats(table, column) {
  var query = 'SELECT count(1), min(' + column + '), max(' + column + '), avg(' + column + ') FROM ' + table;

  executeQuery(query, function(data) {
    $("#input").hide();
    $("#body").prop("class", "full");
    $("#results").data("mode", "query");
    buildTable(data);
  });
}

function buildTableFilters(name, type) {
  getTableStructure(name, { type: type }, function(data) {
    if (data.rows.length == 0) {
      $("#pagination .filters").hide();
    }
    else {
      $("#pagination .filters").show();
    }

    pwcFilter.columns = data.rows.map(function(row) { return row[0]; });
    pwcColumnTypes = {};
    data.rows.forEach(function(row) { pwcColumnTypes[row[0]] = row[1]; });
    pwcRenderConditions();
  });
}

var objectAutocompleter = {
  getCompletions: function (editor, session, pos, prefix, callback) {
    callback(null, autocompleteObjects);
  }
}

function initEditor() {
  var writeQueryTimeout = null;

  editor = ace.edit("custom_query");
  editor.setOptions({
    enableBasicAutocompletion: true,
    enableLiveAutocompletion: true,
  });
  editor.completers.push(objectAutocompleter);

  editor.setFontSize(13);
  editor.setTheme("ace/theme/tomorrow");
  editor.setShowPrintMargin(false);
  editor.getSession().setMode("ace/mode/pgsql");
  editor.getSession().setTabSize(2);
  editor.getSession().setUseSoftTabs(true);

  editor.commands.addCommands([{
    name: "run_query",
    bindKey: {
      win: "Ctrl-Enter",
      mac: "Command-Enter"
    },
    exec: function(editor) {
      runQuery();
    }
  }, {
    name: "explain_query",
    bindKey: {
      win: "Ctrl-E",
      mac: "Command-E"
    },
    exec: function(editor) {
      runExplain();
    }
  }]);

  editor.on("change", function() {
    if (writeQueryTimeout) {
      clearTimeout(writeQueryTimeout);
    }

    writeQueryTimeout = setTimeout(function() {
      localStorage.setItem("pgweb_query", editor.getValue());
    }, 1000);
  });

  var query = localStorage.getItem("pgweb_query");
  if (query && query.length > 0) {
    editor.setValue(query);
    editor.clearSelection();
  }
}

function addShortcutTooltips() {
  if (navigator.userAgent.indexOf("OS X") > 0) {
    $("#run").attr("title", "Shortcut: ⌘+Enter");
    $("#explain").attr("title", "Shortcut: ⌘+E");
  }
  else {
    $("#run").attr("title", "Shortcut: Ctrl+Enter");
    $("#explain").attr("title", "Shortcut: Ctrl+E");
  }
}

// Get the latest release from Github API
function getLatestReleaseInfo(current) {
  try {
    $.get("https://api.github.com/repos/sosedoff/pgweb/releases/latest", function(release) {
      if (release.name != current.version) {
        var message = "Update available. Check out " + release.tag_name + " on <a target='_blank' href='" + release.html_url + "'>Github</a>";
        $(".connection-settings .update").html(message).fadeIn();
      }
    });
  }
  catch(error) {
    console.log("Cant get last release from github:", error);
  }
}

function showConnectionSettings() {
  // Show the current postgres version
  $(".connection-settings .version").text("v" + appInfo.version).show();
  $("#connection_window").show();
  initConnectionWindow();

  // Check github release page for updates
  getLatestReleaseInfo(appInfo);

  getBookmarks(function(data) {
    if (data.error) {
      console.log("Error while fetching bookmarks:", data.error);
      return;
    }

    if (data.length > 0) {
      // Set bookmarks in global var
      bookmarks = data;

      // Remove all existing bookmark options
      $("#connection_bookmarks").html("");

      // Add blank option
      $("<option value=''>Select a bookmarked database to connect to</option>").appendTo("#connection_bookmarks");

      // Add all available bookmarks
      for (key of data) {
        $("<option value='" + key + "''>" + key + "</option>").appendTo("#connection_bookmarks");
      }

      pwcRenderPalette(data);

      $(".bookmarks").show();
    }
    else {
      if (appFeatures.bookmarks_only) {
        $("#connection_error").html("Running in <b>bookmarks-only</b> mode but <b>NO</b> bookmarks configured.").show();
        $(".open-connection").hide();
      } else {
        $(".bookmarks").hide();
      }
    }
  });
}

function initConnectionWindow() {
  if (appFeatures.bookmarks_only) {
    $(".connection-group-switch").hide();
    $(".connection-scheme-group").hide();
    $(".connection-bookmarks-group").show();
    $(".connection-standard-group").hide();
    $(".connection-ssh-group").hide();
  } else {
    $(".connection-group-switch").show();
    $(".connection-scheme-group").hide();
    $(".connection-bookmarks-group").show();
    $(".connection-standard-group").show();
    $(".connection-ssh-group").hide();
  }
}

function getConnectionString() {
  var url  = $.trim($("#connection_url").val());
  var mode = $(".connection-group-switch button.active").attr("data");
  var ssl  = $("#connection_ssl").val();

  if (mode == "standard" || mode == "ssh") {
    var host = $("#pg_host").val();
    var port = $("#pg_port").val();
    var user = $("#pg_user").val();
    var pass = encodeURIComponent($("#pg_password").val());
    var db   = $("#pg_db").val();

    if (port.length == 0) {
      port = "5432";
    }

    url = "postgres://" + user + ":" + pass + "@" + host + ":" + port + "/" + db + "?sslmode=" + ssl;
  }
  else {
    var local = url.indexOf("localhost") != -1 || url.indexOf("127.0.0.1") != -1;

    if (local && url.indexOf("sslmode") == -1) {
      url += "?sslmode=" + ssl;
    }
  }

  return url;
}

// Add a context menu to the results table header columns
function bindTableHeaderMenu() {
  $("#results_header").contextmenu({
    scopes: "th",
    target: "#results_header_menu",
    before: function(e, element, target) {
      // Enable menu for browsing table rows view only.
      if ($("#results").data("mode") != "browse") {
        e.preventDefault();
        this.closemenu();
        return false;
      }
    },
    onItem: function(context, e) {
      var menuItem = $(e.target);

      switch(menuItem.data("action")) {
        case "copy_name":
          copyToClipboard($(context).data("name"));
          break;

        case "unique_values":
          showUniqueColumnsValues(
            $("#results").data("table"), // table name
            $(context).data("name"),     // column name
            menuItem.data("counts")      // display counts
          );
          break;

        case "num_stats":
          showFieldNumStats(
            $("#results").data("table"), // table name
            $(context).data("name")      // column name
          );
          break;
      }
    }
  });

  $("#results_body").contextmenu({
    scopes: "td",
    target: "#results_row_menu",
    before: function(e, element, target) {
      var browseMode = $("#results").data("mode");
      var isEmpty    = $("#results").hasClass("empty");
      var isAllowed  = browseMode == "browse" || browseMode == "query";

      if (isEmpty || !isAllowed) {
        e.preventDefault();
        this.closemenu();
        return false;
      }
    },
    onItem: function(context, e) {
      var menuItem = $(e.target);

      switch(menuItem.data("action")) {
        case "display_value":
          // pwc: open the row in the details panel at this column
          var td = $(context).closest("td");
          td.closest("tr").trigger("click");
          pwcFocusField($("#results_header th").eq(td.index()).data("name"));
          break;
        case "copy_value":
          copyToClipboard($(context).text());
          break;
        case "filter_by_value":
          var colIdx   = $(context).data("col");
          var colValue = $(context).text();
          var colName  = $("#results_header th").eq(colIdx).data("name");

          pwcFilterSetMode("build");
          pwcFilter.conds = [{ col: colName, op: "=", val: colValue, join: "AND" }];
          pwcRenderConditions();
          $("#rows_filter").submit();
      }
    }
  });
}

function bindCurrentDatabaseMenu() {
  $("#current_database").contextmenu({
    target: "#current_database_context_menu",
    onItem: function(context, e) {
      var menuItem = $(e.target);

      switch(menuItem.data("action")) {
        case "show_db_stats":
          showDatabaseStats();
          break;
        case "download_db_stats":
          downloadDatabaseStats();
          break;
        case "server_settings":
          showServerSettings();
          break;
        case "export":
          openInNewWindow("api/export");
          break;
      }
    }
  });
}

function bindDatabaseObjectsFilter() {
  var filterTimeout = null;

  $("#filter_database_objects").on("keyup", function (e) {
    clearTimeout(filterTimeout);

    var val = $(this).val().trim();

    // Reset search on ESC
    if (e.keyCode == 27 || val == "") {
      resetObjectsFilter();
      return;
    }

    $(".clear-objects-filter").show();
    $(".schema-group").addClass("expanded");

    filterTimeout = setTimeout(function() {
      filterObjectsByName(val)
    }, 200);
  });

  $(".clear-objects-filter").on("click", function(e) {
    resetObjectsFilter();
  });
}

function resetObjectsFilter() {
  $("#filter_database_objects").val("");
  $("#objects li.schema-item").show();
  $(".clear-objects-filter").hide();
}

function filterObjectsByName(query) {
  $("#objects li.schema-item").each(function (idx, el) {
    var item = $(el);
    var name = $(el).data("name");

    if (name.indexOf(query) < 0) {
      item.hide();
    } else {
      item.show();
    }
  });
}

function getQuotedSchemaTableName(table) {
  if (typeof table === "string" && table.indexOf(".") > -1) {
    var schemaTableComponents = table.split(".");
    return ['"', schemaTableComponents[0], '"."', schemaTableComponents[1], '"'].join('');
  }
  return table;
}

function bindContextMenus() {
  bindTableHeaderMenu();
  bindCurrentDatabaseMenu();

  $(".schema-group ul").each(function(id, el) {
    var group = $(el).data("group");

    if (group == "table") {
      $(el).contextmenu({
        target: "#tables_context_menu",
        scopes: "li.schema-table",
        onItem: function(context, e) {
          var el      = $(e.target);
          var table   = getQuotedSchemaTableName($(context[0]).data("id"));
          var action  = el.data("action");
          performTableAction(table, action, el);
        }
      });
    }

    if (group == "view") {
      $(el).contextmenu({
        target: "#view_context_menu",
        scopes: "li.schema-view",
        onItem: function(context, e) {
          var el      = $(e.target);
          var table   = getQuotedSchemaTableName($(context[0]).data("id"));
          var action  = el.data("action");
          performViewAction(table, action, el);
        }
      });
    }

    if (group == "materialized_view") {
      $(el).contextmenu({
        target: "#view_context_menu",
        scopes: "li.schema-materialized_view",
        onItem: function(context, e) {
          var el      = $(e.target);
          var table   = getQuotedSchemaTableName($(context[0]).data("id"));
          var action  = el.data("action");
          performViewAction(table, action, el);
        }
      });
    }
  });
}

function toggleDatabaseSearch() {
  $("#current_database").toggle();
  $("#database_search").toggle();
}

function enableDatabaseSearch(data) {
  var input = $("#database_search");

  input.typeahead("destroy");

  input.typeahead({
    source: data,
    minLength: 0,
    items: "all",
    autoSelect: false,
    fitToElement: true
  });

  input.typeahead("lookup").focus();

  input.on("focusout", function(e){
    toggleDatabaseSearch();
    input.off("focusout");
  });
}

function bindInputResizeEvents() {
  var height = sessionStorage.getItem("input_height");
  if (height) {
    resizeInput(height);
    checkInputSize();
  }

  $("body").on("mousemove", onInputResize);
  $("body").on("mouseup", endInputResize);
  $("#input_resize_handler").on("mousedown", beginInputResize);
  $(window).on("resize", checkInputSize);
}

function checkInputSize() {
  var inputHeight = $("#input").height();
  var bodyHeight = $("#body").height();

  if (bodyHeight == 0 || inputHeight == 0) return;

  if (inputHeight > bodyHeight || bodyHeight - inputHeight < 200) {
    resizeInput(bodyHeight - 200);
  }
}

function resizeInput(height) {
  if (height < 100) height = 100;

  var diff = 50 + 12; // actions box + padding

  $("#input").height(height);
  $("#input .input-wrapper").height(height - diff);
  $("#custom_query").height(height - diff);
  $("#output").css("top", height + "px");

  if (editor) {
    editor.resize();
  }
}

function beginInputResize() {
  inputResizing = true;
  inputResizeOffset = $("#input").offset().top;

  $("html").css("cursor", "row-resize");
  $("#input_resize_handler").addClass("dragging");
}

function endInputResize() {
  if (!inputResizing) return;

  inputResizing = false;
  inputResizeOffset = null;

  $("html").css("cursor", "auto");
  $("#input_resize_handler").removeClass("dragging");

  // Save current settings for page reloads
  sessionStorage.setItem("input_height", $("#input").height());
}

function onInputResize(event) {
  if (!inputResizing) return;

  var computedHeight = event.clientY - inputResizeOffset;
  if (computedHeight < 150) computedHeight = 150;

  resizeInput(computedHeight);
}

function bindContentModalEvents() {
  var contentModal = document.getElementById("content_modal");

  $(window).on("click", function(e) {
    // Automatically hide the modal on any click outside of the modal window
    if (e.target && !contentModal.contains(e.target)) {
      $("#content_modal").hide();
    }
  });

  $("#content_modal .content-modal-action").on("click", function() {
    switch ($(this).data("action")) {
      case "copy":
        copyToClipboard(pwcCell.json !== undefined ? JSON.stringify(pwcCell.json, null, 2) : pwcCell.raw);
        $("#content_modal .pwc-copied").text("Copied").show().delay(1200).fadeOut(200);
        break;
      case "close":
        $("#content_modal").hide();
        break;
      case "expand":
        pwcSetAllFolds(true);
        break;
      case "collapse":
        pwcSetAllFolds(false);
        break;
    }
  });

  // pwc: the row details panel (single click) replaced the double-click cell popup
}

$(document).ready(function() {
  bindInputResizeEvents();
  bindContentModalEvents();

  $("#table_content").on("click",     function() { showTableContent();     });
  $("#table_structure").on("click",   function() { showTableStructure();   });
  $("#table_indexes").on("click",     function() { showTableIndexes();     });
  $("#table_constraints").on("click", function() { showTableConstraints(); });
  $("#table_history").on("click",     function() { showQueryHistory();     });
  $("#table_query").on("click",       function() { showQueryPanel();       });
  $("#table_connection").on("click",  function() { showConnectionPanel();  });
  $("#table_activity").on("click",    function() { showActivityPanel();    });

  $("#run").on("click", function() {
    runQuery();
  });

  $("#explain").on("click", function() {
    runExplain();
  });

  $("#analyze").on("click", function() {
    runAnalyze();
  });

  $("#csv").on("click", function() {
    exportTo("csv");
  });

  $("#json").on("click", function() {
    exportTo("json");
  });

  $("#xml").on("click", function() {
    exportTo("xml");
  });

  $("#results_view").on("click", ".copy", function() {
    copyToClipboard($(this).parent().text());
  });

  $("#results").on("click", "tr", function(e) {
    $("#results tr.selected").removeClass();
    $(this).addClass("selected");
    if ($(this).closest("tbody").length && !$(e.target).closest("a").length) pwcShowDetails($(this));
  });

  $("#objects").on("click", ".schema-group-title", function(e) {
    $(this).parent().toggleClass("expanded");
  });

  $("#objects").on("click", ".schema-name", function(e) {
    $(this).parent().toggleClass("expanded");
  });

  $("#objects").on("click", "li", function(e) {
    currentObject = {
      name: $(this).data("id"),
      type: $(this).data("type")
    };

    $("#objects li").removeClass("active");
    $(this).addClass("active");
    $(".current-page").data("page", 1);
    pwcFilterReset();

    if (currentObject.type == "function") {
      sessionStorage.setItem("tab", "table_structure");
    } else {
      showTableInfo();
    }

    switch(sessionStorage.getItem("tab")) {
      case "table_content":
        showTableContent();
        break;
      case "table_structure":
        showTableStructure();
        break;
      case "table_constraints":
        showTableConstraints();
        break;
      case "table_indexes":
        showTableIndexes();
        break;
      default:
        showTableContent();
    }
  });

  $("#results").on("click", "a.row-action", function(e) {
    e.preventDefault();

    var action = $(this).data("action");
    var value  = $(this).data("value");

    performRowAction(action, value);
  })

  $("#results").on("click", "th", function(e) {
    if (!$("#table_content").hasClass("selected")) return;

    var sortColumn = $(this).data("name");
    var sortOrder  = $(this).data("order") === "ASC" ? "DESC" : "ASC";

    $(this).data("order", sortOrder);
    showTableContent(sortColumn, sortOrder);
  });

  $("#refresh_tables").on("click", function() {
    loadSchemas();
  });

  $("#rows_filter").on("submit", function(e) {
    e.preventDefault();
    $(".current-page").data("page", 1);
    showTableContent();
  });

  $(".change-limit").on("click", function() {
    pwcPrompt({ title: "Rows per page", value: getRowsLimit(), ok: "Apply", type: "number" }, function(limit) {
      if (limit && limit >= 1) {
        $(".current-page").data("page", 1);
        setRowsLimit(limit);
        showTableContent();
      }
    });
  });

  $("button.reset-filters").on("click", function() {
    pwcFilterReset();
    showTableContent();
  });

  pwcBindFilterEvents();
  pwcBindKeys();

  $("#pagination .next-page").on("click", function() {
    var current = $(".current-page").data("page");
    var total   = $(".current-page").data("pages");

    if (total > current) {
      $(".current-page").data("page", current + 1);
      showPaginatedTableContent();

      if (current + 1 == total) {
        $(this).prop("disabled", "disabled");
      }
    }

    if (current > 1) {
      $(".prev-page").prop("disabled", "");
    }
  });

  $("#pagination .prev-page").on("click", function() {
    var current = $(".current-page").data("page");

    if (current > 1) {
      $(".current-page").data("page", current - 1);
      $(".next-page").prop("disabled", "");
      showPaginatedTableContent();
    }

    if (current == 1) {
      $(this).prop("disabled", "disabled");
    }
  });

  $("#current_database").on("click", function(e) {
    apiCall("get", "/databases", {}, function(resp) {
      toggleDatabaseSearch();
      enableDatabaseSearch(resp);
    });
  });

  $("#database_search").change(function(e) {
    var current = $("#database_search").typeahead("getActive");
    if (current && current == $("#database_search").val()) {
      apiCall("post", "/switchdb", { db: current }, function(resp) {
        if (resp.error) {
          pwcNotify(resp.error);
          return;
        };
        window.location.reload();
      });
    };
  });

  $("#edit_connection").on("click", function() {
    if (connected) {
      $("#close_connection_window").show();
    }

    showConnectionSettings();
  });

  $("#close_connection").on("click", function() {

    disconnect(function() {
      showConnectionSettings();
      resetTable();
      $("#close_connection_window").hide();
    });
  });

  $("#close_connection_window").on("click", function() {
    $("#connection_window").hide();
  });

  $("#connection_url").on("change", function() {
    if ($(this).val().indexOf("localhost") != -1) {
      $("#connection_ssl").val("disable");
    }
  });

  $("#pg_host").on("change", function() {
    var value = $(this).val();

    if (value.indexOf("localhost") != -1 || value.indexOf("127.0.0.1") != -1) {
      $("#connection_ssl").val("disable");
    }
  });

  $(".connection-group-switch button").on("click", function() {
    $(".connection-group-switch button").removeClass("active");
    $(this).addClass("active");

    switch($(this).attr("data")) {
      case "scheme":
        $(".connection-scheme-group").show();
        $(".connection-standard-group").hide();
        $(".connection-ssh-group").hide();
        return;
      case "standard":
        $(".connection-scheme-group").hide();
        $(".connection-standard-group").show();
        $(".connection-ssh-group").hide();
        return;
      case "ssh":
        $(".connection-scheme-group").hide();
        $(".connection-standard-group").show();
        $(".connection-ssh-group").show();
        return;
    }
  });

  $("#connection_bookmarks").on("change", function(e) {
    var selection = $(this).val();

    var inputs = [
      $("#connection_form input[type='text']"),
      $("#connection_form input[type='password']"),
      $("#connection_ssl")
    ];

    inputs.forEach(function(selector) {
      selector.val("").prop("disabled", selection == "" ? "" : "disabled");
    });
  });

  $("#connection_form").on("submit", function(e) {
    e.preventDefault();

    var button = $(this).find("button.open-connection");
    var params = {};
    var bookmarkID = $.trim($("#connection_bookmarks").val());

    if (bookmarkID != "") {
      params["bookmark_id"] = $("#connection_bookmarks").val();
    }
    else {
      params.url = getConnectionString();
      if (params.url.length == 0) {
        return;
      }

      if ($(".connection-group-switch button.active").attr("data") == "ssh") {
        params["ssh"]              = 1
        params["ssh_host"]         = $("#ssh_host").val();
        params["ssh_port"]         = $("#ssh_port").val();
        params["ssh_user"]         = $("#ssh_user").val();
        params["ssh_password"]     = $("#ssh_password").val();
        params["ssh_key"]          = $("#ssh_key").val();
        params["ssh_key_password"] = $("#ssh_key_password").val()
      }
    }

    $("#connection_error").hide();
    button.prop("disabled", true).text("Please wait...");

    apiCall("post", "/connect", params, function(resp) {
      button.prop("disabled", false).text("Connect");

      if (resp.error) {
        connected = false;
        $("#connection_error").text(resp.error).show();
      }
      else {
        connected = true;
        loadSchemas();
        loadLocalQueries();

        $("#connection_window").hide();
        $("#current_database").text(resp.current_database);
        pwcSetEnv(params["bookmark_id"] || resp.current_database);
        $("#main").show();
      }
    });
  });

  initEditor();
  addShortcutTooltips();
  bindDatabaseObjectsFilter();

  // Set session from the url
  var reqUrl = new URL(window.location);
  var sessionId = reqUrl.searchParams.get("session");

  if (sessionId && sessionId != "") {
    sessionStorage.setItem("session_id", sessionId);
    window.history.pushState({}, document.title, window.location.pathname);
  }

  getInfo(function(resp) {
    if (resp.error) {
      pwcNotify("Unable to fetch app info: " + resp.error + ". Please reload the browser page.");
      return;
    }

    appInfo = resp.app;
    appFeatures = resp.features;

    getConnection(function(resp) {
      if (resp.error) {
        connected = false;
        showConnectionSettings();
        $(".connection-actions").show();
        return;
      }

      connected = true;
      loadSchemas();
      loadLocalQueries();

      $("#current_database").text(resp.current_database);
      pwcSetEnv(sessionStorage.getItem("pwc_env") || resp.current_database);
      $("#main").show();

      if (!appFeatures.session_lock) {
        $(".connection-actions").show();
      }
    });
  });
});


// =============================================================================================================
// pwc (bob-agentic/pgweb, branch pwc): command-palette connect window, main/feat colour identity, multi-condition
// filters, JSON cell viewer with folding. Everything below is ours; the upstream code above only calls into it.
// =============================================================================================================

// Bookmarks: "main" (lo.dev) first, then the rest. One line of context under each name.
var PWC_DB_INFO = [
  [/main|lo\.dev|flynn_lo/i,    "main",  "lo.dev · flynn_lo · migrated on every merge to main"],
  [/feat|flynn_feat/i,          "feat",  "feat.dev · flynn_feat · fresh branch of main on every feat deploy"],
];
function pwcEnvOf(name) {
  for (var i = 0; i < PWC_DB_INFO.length; i++) if (PWC_DB_INFO[i][0].test(name || "")) return PWC_DB_INFO[i];
  return [null, "other", ""];
}

var pwcPaletteSel = 0;
function pwcRenderPalette(names) {
  var sorted = names.slice().sort(function(a, b) {
    var ai = PWC_DB_INFO.indexOf(pwcEnvOf(a)), bi = PWC_DB_INFO.indexOf(pwcEnvOf(b));
    return (ai < 0 ? 99 : ai) - (bi < 0 ? 99 : bi) || a.localeCompare(b);
  });
  var box = $("#pwc_palette_opts").empty();
  sorted.forEach(function(name, i) {
    var env = pwcEnvOf(name);
    $("<button type='button' class='pwc-opt' role='option'></button>")
      .addClass("env-" + env[1])
      .attr("data-bookmark", name)
      .append("<span class='dot'></span>")
      .append($("<span class='t'></span>").append($("<b></b>").text(name)).append($("<small></small>").text(env[2])))
      .append($("<kbd></kbd>").text(i + 1).attr("title", "Press " + (i + 1) + " to open " + name))
      .on("click", function() { pwcConnectBookmark(name); })
      .on("mouseenter", function() { pwcPaletteSelect(i); })
      .appendTo(box);
  });
  $("#pwc_palette_hint").text(sorted.length + (sorted.length == 1 ? " database" : " databases") + " on pwc");
  $("#pwc_palette_err").hide();
  $(".pwc-palette-back").toggle(!!connected);
  $("body").toggleClass("pwc-palette-mode", appFeatures.bookmarks_only && sorted.length > 0);
  pwcPaletteSelect(0);
}
function pwcPaletteSelect(i) {
  var opts = $("#pwc_palette_opts .pwc-opt");
  if (!opts.length) return;
  pwcPaletteSel = (i + opts.length) % opts.length;
  opts.removeClass("sel").eq(pwcPaletteSel).addClass("sel");
}
function pwcConnectBookmark(name) {
  $("#pwc_palette_opts .pwc-opt").prop("disabled", true);
  $("#pwc_palette_err").hide();
  apiCall("post", "/connect", { bookmark_id: name }, function(resp) {
    $("#pwc_palette_opts .pwc-opt").prop("disabled", false);
    if (resp.error) {
      $("#pwc_palette_err").text("Could not open " + name + ": " + resp.error +
        (/feat/i.test(name) ? " (feat.dev may be mid-deploy; try again in a minute)" : "")).show();
      return;
    }
    connected = true;
    resetTable();
    loadSchemas();
    loadLocalQueries();
    $("#connection_window").hide();
    $("#current_database").text(resp.current_database);
    pwcSetEnv(name);
    $("#main").show();
    $(".connection-actions").show();
  });
}

// main / feat identity: a coloured top edge, the badge in the sidebar, the active table.
function pwcSetEnv(name) {
  var env = pwcEnvOf(name)[1];
  sessionStorage.setItem("pwc_env", name || "");
  $("body").removeClass("env-main env-feat env-other").addClass("env-" + env);
  $("#pwc_env").text(env == "other" ? "db" : env);
  document.title = (env == "other" ? "" : env + " · ") + ($("#current_database").text() || "pgweb");
}

// ---- filters ------------------------------------------------------------------------------------------------
var PWC_OPS = [
  ["=",           function(c, v) { return c + " = " + pwcLit(v); }],
  ["≠",           function(c, v) { return c + " <> " + pwcLit(v); }],
  [">",           function(c, v) { return c + " > " + pwcLit(v); }],
  ["≥",           function(c, v) { return c + " >= " + pwcLit(v); }],
  ["<",           function(c, v) { return c + " < " + pwcLit(v); }],
  ["≤",           function(c, v) { return c + " <= " + pwcLit(v); }],
  ["contains",    function(c, v) { return c + "::text ILIKE " + pwcLit("%" + v + "%"); }],
  ["starts with", function(c, v) { return c + "::text ILIKE " + pwcLit(v + "%"); }],
  ["in",          function(c, v) { return c + " IN (" + String(v).split(",").map(function(x) { return pwcLit($.trim(x)); }).join(", ") + ")"; }],
  ["is null",     function(c)    { return c + " IS NULL"; }, true],
  ["is not null", function(c)    { return c + " IS NOT NULL"; }, true],
];
var pwcFilter = { mode: "build", columns: [], conds: [] };

function pwcLit(v) { return "'" + String(v).replace(/'/g, "''") + "'"; }
function pwcOp(name) { for (var i = 0; i < PWC_OPS.length; i++) if (PWC_OPS[i][0] == name) return PWC_OPS[i]; return PWC_OPS[0]; }
function pwcCondSql(c) { return pwcOp(c.op)[1]('"' + c.col.replace(/"/g, '""') + '"', c.val); }
function pwcCondReady(c) { return c.col && (pwcOp(c.op)[2] || $.trim(c.val) !== ""); }

function pwcFilterWhere() {
  if (pwcFilter.mode == "sql") return $.trim($("#pwc_sql_input").val());
  var parts = [];
  pwcFilter.conds.filter(pwcCondReady).forEach(function(c, i) {
    parts.push((i ? c.join + " " : "") + pwcCondSql(c));
  });
  return parts.join(" ");
}

function pwcFilterReset() {
  pwcFilter.conds = [{ col: "", op: "=", val: "", join: "AND" }];
  $("#pwc_sql_input").val("");
  pwcRenderConditions();
}

function pwcFilterSetMode(mode) {
  if (mode == "sql" && pwcFilter.mode != "sql") $("#pwc_sql_input").val(pwcFilterWhere());
  pwcFilter.mode = mode;
  $("#pwc_conds").toggle(mode == "build");
  $("#pwc_sql").toggle(mode == "sql");
  $("#rows_filter .pwc-seg button").each(function() { $(this).toggleClass("on", $(this).data("fmode") == mode); });
  if (mode == "sql") $("#pwc_sql_input").focus();
  pwcLayout();
}

function pwcRenderConditions() {
  if (!pwcFilter.conds.length) pwcFilter.conds = [{ col: "", op: "=", val: "", join: "AND" }];
  var box = $("#pwc_conds").empty();
  pwcFilter.conds.forEach(function(c, i) {
    var row = $("<div class='pwc-cond'></div>").attr("data-i", i);
    $("<button type='button' class='join'></button>").text(c.join).toggleClass("first", i == 0).attr("title", "Switch AND / OR").appendTo(row);
    var col = $("<select class='col'></select>").append("<option value=''>column</option>");
    pwcFilter.columns.forEach(function(name) { $("<option></option>").attr("value", name).text(name).prop("selected", name == c.col).appendTo(col); });
    row.append(col);
    var op = $("<select class='op'></select>");
    PWC_OPS.forEach(function(o) { $("<option></option>").attr("value", o[0]).text(o[0]).prop("selected", o[0] == c.op).appendTo(op); });
    row.append(op);
    $("<input type='text' class='val' spellcheck='false' autocomplete='off'>")
      .attr("placeholder", c.op == "in" ? "a, b, c" : "value").val(c.val).prop("disabled", !!pwcOp(c.op)[2]).appendTo(row);
    $("<button type='button' class='x' title='Remove condition'>&times;</button>").appendTo(row);
    box.append(row);
  });
  box.append("<div class='pwc-cond-foot'><button type='button' class='add'>+ Add condition</button><span class='preview'></span></div>");
  pwcUpdatePreview();
  pwcLayout();
}

function pwcUpdatePreview() {
  var w = pwcFilterWhere();
  $("#pwc_conds .preview").text(w ? "where " + w : "No filter: all rows");
}

function pwcBindFilterEvents() {
  var box = $("#pwc_conds");
  box.on("click", ".join", function() {
    var c = pwcFilter.conds[$(this).closest(".pwc-cond").data("i")];
    c.join = c.join == "AND" ? "OR" : "AND";
    pwcRenderConditions();
  });
  box.on("change", "select.col", function() {
    pwcFilter.conds[$(this).closest(".pwc-cond").data("i")].col = $(this).val();
    pwcUpdatePreview();
    $(this).closest(".pwc-cond").find("input.val").focus();
  });
  box.on("change", "select.op", function() {
    pwcFilter.conds[$(this).closest(".pwc-cond").data("i")].op = $(this).val();
    pwcRenderConditions();
  });
  box.on("input", "input.val", function() {
    pwcFilter.conds[$(this).closest(".pwc-cond").data("i")].val = $(this).val();
    pwcUpdatePreview();
  });
  box.on("click", ".x", function() {
    pwcFilter.conds.splice($(this).closest(".pwc-cond").data("i"), 1);
    pwcRenderConditions();
  });
  box.on("click", ".add", function() {
    pwcFilter.conds.push({ col: "", op: "=", val: "", join: "AND" });
    pwcRenderConditions();
    $("#pwc_conds select.col").last().focus();
  });
  $("#rows_filter .pwc-seg button").on("click", function() { pwcFilterSetMode($(this).data("fmode")); });
  $(window).on("resize", pwcLayout);
  // The filter bar's height changes with conditions, columns loading and window width.
  if (window.ResizeObserver) new ResizeObserver(pwcLayout).observe(document.getElementById("pagination"));
  pwcFilterReset();
}

// The filter bar grows with its conditions; keep the results below it.
function pwcLayout() {
  var h = $("#pagination").outerHeight();
  if (h > 0) document.documentElement.style.setProperty("--pwc-pagination-h", h + "px");
}

// ---- cell content: JSON as a folding tree, anything else as text ----------------------------------------------
var pwcCell = { raw: "", json: undefined };

function pwcParseJSON(value) {
  var t = $.trim(value);
  if (t.length < 2 || (t[0] != "{" && t[0] != "[")) return undefined;
  try { var v = JSON.parse(t); return typeof v == "object" && v !== null ? v : undefined; } catch (e) { return undefined; }
}

function pwcEsc(s) { return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;"); }

function pwcLeaf(v) {
  if (v === null) return "<span class='j-null'>null</span>";
  if (typeof v == "string") return "<span class='j-str'>" + pwcEsc(JSON.stringify(v)) + "</span>";
  if (typeof v == "boolean") return "<span class='j-bool'>" + v + "</span>";
  return "<span class='j-num'>" + v + "</span>";
}

// Rendered on demand: a node's children are built the first time it is opened, and long arrays/objects show
// PWC_CHUNK children at a time ("Show more"). Opening a 3 MB document builds only what is visible.
// No observers: the popup is rendered once per cell and then only on clicks.
var PWC_CHUNK = 200;

// path[0] names the document (pwcRoots): the cell popup ("cell") or a details-panel field ("f<n>").
var pwcRoots = {};
function pwcAt(path) {
  var v = pwcRoots[path[0]];
  for (var i = 1; i < path.length; i++) v = v[path[i]];
  return v;
}

function pwcNode(v, key, last, depth, openDepth, path) {
  var k = key === null ? "" : "<span class='j-key'>" + pwcEsc(JSON.stringify(key)) + "</span><span class='j-p'>: </span>";
  var comma = last ? "" : "<span class='j-p'>,</span>";
  if (v === null || typeof v != "object") return "<div class='j-leaf'>" + k + pwcLeaf(v) + comma + "</div>";
  var arr = Array.isArray(v);
  var n = arr ? v.length : Object.keys(v).length;
  var o = arr ? "[" : "{", c = arr ? "]" : "}";
  if (n == 0) return "<div class='j-leaf'>" + k + "<span class='j-p'>" + o + c + "</span>" + comma + "</div>";
  var open = depth < openDepth;
  return "<details data-path='" + pwcEsc(JSON.stringify(path)) + "' data-depth='" + depth + "'" + (open ? " open" : " data-lazy='1'") + ">" +
    "<summary>" + k + "<span class='j-p'>" + o + "</span>" +
    "<span class='j-pv'>" + n.toLocaleString() + (arr ? (n == 1 ? " item" : " items") : (n == 1 ? " key" : " keys")) + "</span>" +
    "<span class='j-p j-fold-end'>" + c + "</span>" + (last ? "" : "<span class='j-p j-fold-end'>,</span>") + "</summary>" +
    "<div class='j-ch'>" + (open ? pwcChildren(v, depth, openDepth, path, 0) : "") + "</div>" +
    "<div class='j-end'><span class='j-p'>" + c + "</span>" + comma + "</div></details>";
}

function pwcChildren(v, depth, openDepth, path, start) {
  var arr = Array.isArray(v), keys = arr ? null : Object.keys(v), n = arr ? v.length : keys.length;
  var end = Math.min(n, start + PWC_CHUNK), html = "";
  for (var i = start; i < end; i++) {
    var key = arr ? i : keys[i];
    html += pwcNode(v[key], arr ? null : key, i == n - 1, depth + 1, openDepth, path.concat([key]));
  }
  if (end < n) {
    html += "<button type='button' class='j-more' data-path='" + pwcEsc(JSON.stringify(path)) + "' data-depth='" + depth + "' data-start='" + end + "'>" +
      "Show " + Math.min(PWC_CHUNK, n - end) + " more (" + (n - end).toLocaleString() + " left)</button>";
  }
  return html;
}

function pwcBindTree(box) {
  if (box.data("pwc-tree")) return;
  box.data("pwc-tree", true);
  // "toggle" does not bubble: listen in the capture phase.
  box[0].addEventListener("toggle", function(e) {
    var d = e.target;
    if (d.tagName != "DETAILS" || !d.open || !d.getAttribute("data-lazy")) return;
    d.removeAttribute("data-lazy");
    var path = JSON.parse(d.getAttribute("data-path")), depth = +d.getAttribute("data-depth");
    $(d).children(".j-ch").html(pwcChildren(pwcAt(path), depth, depth + 1, path, 0));
  }, true);
  box.on("click", ".j-more", function() {
    var b = $(this), path = JSON.parse(b.attr("data-path")), depth = +b.attr("data-depth");
    b.replaceWith(pwcChildren(pwcAt(path), depth, depth + 1, path, +b.attr("data-start")));
  });
}

function pwcCountNodes(v, limit) {
  var n = 0, stack = [v];
  while (stack.length && n < limit) {
    var x = stack.pop(); n++;
    if (x && typeof x == "object") for (var k in x) stack.push(x[k]);
  }
  return n;
}

function showCellContent(value, cell) {
  var column = "", where = "";
  if (cell && cell.length) {
    var td = cell.is("td") ? cell : cell.closest("td");
    column = $("#results_header th").eq(td.index()).data("name") || "";
    var obj = getCurrentObject();
    if (obj && obj.name) where = obj.name;
  }
  pwcCell = { raw: value, json: pwcParseJSON(value) };

  var box = $("#content_modal .content");
  if (pwcCell.json !== undefined) {
    // Typical cells open fully; big documents open two levels and build the rest when you unfold it.
    var openDepth = pwcCountNodes(pwcCell.json, 3000) >= 3000 ? 2 : 99;
    pwcBindTree(box);
    pwcRoots.cell = pwcCell.json;
    box.attr("class", "content j-tree").html(pwcNode(pwcCell.json, null, true, 0, openDepth, ["cell"]));
  } else {
    box.attr("class", "content j-text").text(value);
  }
  $("#content_modal .pwc-cell-column").text(column || "Cell content");
  $("#content_modal .pwc-cell-where").text(where);
  $("#content_modal .pwc-json-only").toggle(pwcCell.json !== undefined);
  $("#content_modal .pwc-copied").hide();
  $("#content_modal").show();
  box.scrollTop(0);
}

function pwcSetAllFolds(open) {
  $("#content_modal .content details").each(function(i) { this.open = open || i == 0; });
}

// ---- keys: palette 1..9 / arrows / Enter / Esc, Ctrl/Cmd+K switch database, JSON popup E / C / Esc ------------
function pwcBindKeys() {
  $(document).on("keydown", function(e) {
    var typing = $(e.target).is("input, textarea, select") || $(e.target).closest(".ace_editor").length;

    if ((e.metaKey || e.ctrlKey) && (e.key == "k" || e.key == "K")) {
      if (connected && $("body").hasClass("pwc-palette-mode") !== false) {
        e.preventDefault();
        if ($("#connection_window").is(":visible")) $("#connection_window").hide();
        else $("#edit_connection").trigger("click");
      }
      return;
    }

    if ($("#connection_window").is(":visible") && $("body").hasClass("pwc-palette-mode")) {
      if (typing) return;
      var opts = $("#pwc_palette_opts .pwc-opt");
      if (/^[1-9]$/.test(e.key) && opts.eq(+e.key - 1).length) { e.preventDefault(); opts.eq(+e.key - 1).trigger("click"); }
      else if (e.key == "ArrowDown") { e.preventDefault(); pwcPaletteSelect(pwcPaletteSel + 1); }
      else if (e.key == "ArrowUp") { e.preventDefault(); pwcPaletteSelect(pwcPaletteSel - 1); }
      else if (e.key == "Enter") { e.preventDefault(); opts.eq(pwcPaletteSel).trigger("click"); }
      else if (e.key == "Escape" && connected) { $("#connection_window").hide(); }
      return;
    }

    if ($("#content_modal").is(":visible")) {
      if (e.key == "Escape") { $("#content_modal").hide(); return; }
      if (typing || pwcCell.json === undefined) return;
      if (e.key == "e" || e.key == "E") pwcSetAllFolds(true);
      if (e.key == "c" || e.key == "C") pwcSetAllFolds(false);
    }
  });
}

// ---- in-page dialogs instead of the browser's alert / confirm / prompt ---------------------------------------
function pwcDialogEl() {
  var d = $("#pwc_dialog");
  if (d.length) return d;
  return $("<div id='pwc_dialog' role='dialog' aria-modal='true'><div class='box'><b class='t'></b><p class='m'></p>" +
    "<input type='text' class='v' spellcheck='false' autocomplete='off'><div class='btns'><button type='button' class='cancel'>Cancel</button>" +
    "<button type='button' class='ok'>OK</button></div></div></div>").appendTo("body");
}
function pwcOpenDialog(o, withInput, cb) {
  var d = pwcDialogEl();
  d.find(".t").text(o.title || "");
  d.find(".m").text(o.message || "").toggle(!!o.message);
  d.find(".v").toggle(withInput).attr("type", o.type || "text").val(withInput ? o.value : "");
  d.find(".ok").text(o.ok || "OK").toggleClass("danger", !!o.danger);
  var close = function() { d.hide(); $(document).off("keydown.pwcdialog"); };
  var done = function() { var v = d.find(".v").val(); close(); cb(v); };
  d.find(".ok").off("click").on("click", done);
  d.find(".cancel").off("click").on("click", close);
  d.off("click").on("click", function(e) { if (e.target === this) close(); });
  $(document).off("keydown.pwcdialog").on("keydown.pwcdialog", function(e) {
    if (e.key == "Escape") { e.stopImmediatePropagation(); close(); }
    if (e.key == "Enter" && !(o.danger && document.activeElement === d.find(".cancel")[0])) { e.preventDefault(); done(); }
    if (e.key == "Enter" && o.danger && document.activeElement === d.find(".cancel")[0]) { e.preventDefault(); close(); }
  });
  d.css("display", "grid");
  // A destructive action starts on Cancel, so Enter alone never drops a table.
  if (withInput) d.find(".v").focus().select(); else d.find(o.danger ? ".cancel" : ".ok").focus();
}
function pwcConfirm(o, cb) { pwcOpenDialog(o, false, function() { cb(); }); }
function pwcPrompt(o, cb) { pwcOpenDialog(o, true, cb); }

// Errors and notes: a toast at the bottom right, gone after a few seconds (click to dismiss).
function pwcNotify(message) {
  var box = $("#pwc_toasts");
  if (!box.length) box = $("<div id='pwc_toasts' aria-live='polite'></div>").appendTo("body");
  var t = $("<div class='pwc-toast'></div>").text(String(message)).appendTo(box);
  t.on("click", function() { t.remove(); });
  setTimeout(function() { t.fadeOut(200, function() { t.remove(); }); }, 6000);
}

// ---- default row order: the primary key ("id" when the key is composite and includes it) ----------------------
var pwcDefaultSort = {};
function pwcLoadDefaultSort(table, cb) {
  getTableConstraints(table, function(data) {
    var col = null;
    (data && data.rows || []).forEach(function(row) {
      var m = /^PRIMARY KEY \((.+)\)$/.exec(row[1] || "");
      if (!m || col) return;
      var cols = m[1].split(",").map(function(c) { return $.trim(c).replace(/^"|"$/g, ""); });
      col = cols.indexOf("id") >= 0 ? "id" : cols[0];
    });
    pwcDefaultSort[table] = col;   // null: no primary key, keep the server's order
    cb();
  });
}

// ---- row details: click a row, see every field top to bottom (JSON as a folding tree) -------------------------
var pwcColumnTypes = {};
function pwcDetailsEl() {
  var d = $("#pwc_details");
  if (d.length) return d;
  d = $("<aside id='pwc_details' aria-label='Row details'>" +
    "<div class='hd'><b>Row details</b><span class='pos'></span>" +
    "<button type='button' class='nav prev' title='Previous row (↑)'>&uarr;</button>" +
    "<button type='button' class='nav next' title='Next row (↓)'>&darr;</button>" +
    "<button type='button' class='x' title='Close (Esc)'>&times;</button></div>" +
    "<div class='search'><input type='text' placeholder='Search for field…' spellcheck='false' autocomplete='off'></div>" +
    "<div class='fields'></div></aside>").appendTo("body");
  d.find(".x").on("click", pwcHideDetails);
  d.find(".prev").on("click", function() { pwcMoveRow(-1); });
  d.find(".next").on("click", function() { pwcMoveRow(1); });
  d.find(".search input").on("input", function() {
    var q = $.trim($(this).val()).toLowerCase();
    d.find(".field").each(function() { $(this).toggle(!q || $(this).data("name").toLowerCase().indexOf(q) >= 0); });
  });
  d.on("click", ".copy", function() {
    var f = $(this).closest(".field"), v = pwcRoots[f.data("root")];
    copyToClipboard(v !== undefined ? JSON.stringify(v, null, 2) : f.find(".val").text());
    $(this).text("Copied"); var b = $(this); setTimeout(function() { b.text("Copy"); }, 1200);
  });
  pwcBindTree(d.find(".fields"));
  return d;
}
function pwcShowDetails(tr) {
  var d = pwcDetailsEl(), box = d.find(".fields").empty();
  var heads = $("#results_header th");
  var rows = $("#results tbody tr");
  d.find(".pos").text("row " + (rows.index(tr) + 1) + " of " + rows.length);
  Object.keys(pwcRoots).forEach(function(k) { if (k != "cell") delete pwcRoots[k]; });
  tr.children("td").each(function(i) {
    var name = heads.eq(i).data("name");
    if (name === undefined) return;
    var div = $(this).children("div"), isNull = div.children("span.null").length > 0;
    var raw = isNull ? null : unescapeHtml(div.html());
    var type = pwcColumnTypes[name] || "";
    var f = $("<div class='field'></div>").attr("data-name", name);
    $("<div class='lbl'></div>").append($("<span class='n'></span>").text(name)).append($("<span class='t'></span>").text(type))
      .append("<button type='button' class='copy'>Copy</button>").appendTo(f);
    var val = $("<div class='val'></div>").appendTo(f);
    var json = isNull ? undefined : pwcParseJSON(raw);
    if (isNull) val.addClass("is-null").text("NULL");
    else if (json !== undefined) {
      var key = "f" + i; pwcRoots[key] = json; f.attr("data-root", key);
      var big = pwcCountNodes(json, 1500) >= 1500;
      val.addClass("j-tree").html(pwcNode(json, null, true, 0, big ? 1 : 3, [key]));
    } else val.text(raw === "" ? "''" : raw).toggleClass("is-empty", raw === "");
    box.append(f);
  });
  d.find(".search input").trigger("input");
  $("body").addClass("pwc-details-open");
}
function pwcHideDetails() {
  $("body").removeClass("pwc-details-open");
  $("#results tr.selected").removeClass("selected");
}
function pwcMoveRow(step) {
  var cur = $("#results tbody tr.selected"), next = step > 0 ? cur.next("tr") : cur.prev("tr");
  if (!next.length) return;
  next.trigger("click");
  var out = $("#output")[0], r = next[0].getBoundingClientRect(), o = out.getBoundingClientRect();
  if (r.top < o.top + 40 || r.bottom > o.bottom) next[0].scrollIntoView({ block: "center" });
}
$(document).on("keydown", function(e) {
  if (!$("body").hasClass("pwc-details-open") || $("#content_modal").is(":visible") || $("#pwc_dialog").is(":visible")) return;
  if ($(e.target).is("input, textarea, select") || $(e.target).closest(".ace_editor").length) {
    if (e.key == "Escape" && $(e.target).closest("#pwc_details").length) { $(e.target).blur(); }
    return;
  }
  if (e.key == "Escape") pwcHideDetails();
  if (e.key == "ArrowDown") { e.preventDefault(); pwcMoveRow(1); }
  if (e.key == "ArrowUp") { e.preventDefault(); pwcMoveRow(-1); }
});

function pwcFocusField(name) {
  var f = $("#pwc_details .field").filter(function() { return $(this).data("name") == name; }).first();
  if (!f.length) return;
  f[0].scrollIntoView({ block: "start" });
  f.addClass("flash"); setTimeout(function() { f.removeClass("flash"); }, 900);
}
