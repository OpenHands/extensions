# Pixeltable

Use this skill when the project already uses Pixeltable. It covers building an application from a spec in phases, TableModel application files, computed columns, embedding indexes, FastAPIRouter routes, UDFs (`pxt.udf`), and the `pxt` CLI (`pxt schema`, `pxt service`, `pxt guide`, `pxt lint`). Release behavior comes from `pxt guide` in the installed Pixeltable (0.7.26 or later). Canonical docs: https://docs.pixeltable.com/

## Triggers

This skill is activated by the following keywords:

- `pixeltable`
- `pxt.udf`
- `pxt.query`
- `pxt.create_table`
- `pxt.tools`
- `pxt.serve`

## What it covers

- Building from a spec in phases, with `pxt lint` clean before the first table
- Application files (`app.py`) with `TableModel` classes, applied by `pxt schema update`
- HTTP routes with `FastAPIRouter`, started by `pxt service update`
- Computed columns that run on insert
- Embedding indexes and similarity search
- UDFs and when an expression is enough
- Schema design: keys, types, nullability, and stored versus computed versus queried values
- Translating a conventional design (workers, queues, status columns) into tables and columns
- Safe changes on a catalog that already has data
- The `pxt` CLI, with release-specific behavior in `pxt guide`

## Links

- [Documentation](https://docs.pixeltable.com/)
- [CLI](https://docs.pixeltable.com/platform/cli)
- [GitHub](https://github.com/pixeltable/pixeltable)
- [Discussions](https://github.com/pixeltable/pixeltable/discussions)
