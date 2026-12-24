export const Refusal = ({ text }: { text: string }) =>
    text ? (
        <p className="text-sm text-destructive" role="alert">
            {text}
        </p>
    ) : null;
